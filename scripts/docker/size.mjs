// Prints how big a Flare image is, layer by layer, and what an update to it
// downloads.
//
//   node scripts/docker/size.mjs IMAGE [--since OLDER_IMAGE]
//
// An image is one that Docker has, or else one that anyone can pull from its
// registry. This compares two published ones, and needs no Docker:
//
//   node scripts/docker/size.mjs ghcr.io/flintsh/flare:rolling \
//     --since ghcr.io/flintsh/flare:latest
//
// Docker's own size is the compressed one when it keeps images in containerd
// and the unpacked one otherwise. This unpacks every layer and adds up its
// files, and packs it again the way a release does, so the numbers mean the
// same on every machine.
//
// Fails when the image is over the budget for its platform, or when a layer
// can't stay the same from one build to the next.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { promisify } from 'node:util'
import { gunzip, gzip } from 'node:zlib'

// In MB, a few percent above what the image needed when they were set. A change
// that is worth its size raises them in the same pull request.
const BUDGETS = {
  amd64: { disk: 218, download: 101 },
  arm64: { disk: 200, download: 97 },
}

const [image, flag, older] = process.argv.slice(2)
if (!image || (flag && (flag !== '--since' || !older))) {
  console.error(
    'Usage: node scripts/docker/size.mjs IMAGE [--since OLDER_IMAGE]'
  )
  process.exit(2)
}

const MANIFESTS = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(', ')
const sum = (values) => values.reduce((total, value) => total + value, 0)
const size = (bytes) =>
  bytes < 1e5
    ? `${(bytes / 1e3).toFixed(1)} kB`
    : `${(bytes / 1e6).toFixed(1)} MB`

/** The files, folders and links in a tar archive, which is what a layer is. */
function* entries(tar) {
  const field = (at, length) =>
    tar.toString('latin1', at, at + length).replace(/\0.*$/s, '')
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0;) {
    const bytes = parseInt(field(at + 124, 12), 8)
    const type = field(at + 156, 1) || '0'
    // Letters are notes about the entry that follows, such as a long name.
    if (/\d/.test(type)) {
      yield {
        name: field(at, 100),
        time: parseInt(field(at + 136, 12), 8),
        isFile: type === '0',
        bytes,
        data: tar.subarray(at + 512, at + 512 + bytes),
      }
    }
    at += 512 + Math.ceil(bytes / 512) * 512
  }
}

/** An image from Docker, whose store may hold its layers packed or unpacked. */
function saved(name) {
  const archive = execFileSync('docker', ['save', name], {
    maxBuffer: Infinity,
  })
  const files = new Map()
  for (const entry of entries(archive)) files.set(entry.name, entry.data)
  const [manifest] = JSON.parse(files.get('manifest.json'))
  return {
    config: JSON.parse(files.get(manifest.Config)),
    layers: manifest.Layers.map((file) => ({ read: () => files.get(file) })),
  }
}

/** An image from a registry. Only its layers' files are worth downloading late. */
async function published(name, arch) {
  let [, host, path, reference] =
    /^(?:([^/]+[.:][^/]+|localhost)\/)?([^:@]+)(?:[:@](.+))?$/.exec(name) ?? []
  if (!path) throw new Error(`Not an image: ${name}`)
  if (!host || host === 'docker.io') {
    host = 'registry-1.docker.io'
    if (!path.includes('/')) path = `library/${path}`
  }
  const base = `${host.startsWith('localhost') ? 'http' : 'https'}://${host}/v2/${path}`
  let token
  const get = async (rest, accept = '*/*') => {
    const ask = () =>
      fetch(`${base}/${rest}`, {
        headers: { accept, ...(token && { authorization: `Bearer ${token}` }) },
      })
    let answer = await ask()
    if (answer.status === 401 && !token) {
      const challenge = Object.fromEntries(
        [
          ...(answer.headers.get('www-authenticate') ?? '').matchAll(
            /(\w+)="([^"]*)"/g
          ),
        ].map(([, key, value]) => [key, value])
      )
      const { realm, ...query } = challenge
      const grant = await fetch(`${realm}?${new URLSearchParams(query)}`)
      token = (await grant.json()).token
      answer = await ask()
    }
    if (!answer.ok) throw new Error(`${name}: ${rest} gave ${answer.status}`)
    return answer
  }

  let manifest = await (
    await get(`manifests/${reference ?? 'latest'}`, MANIFESTS)
  ).json()
  if (manifest.manifests) {
    const match = manifest.manifests.find(
      ({ platform }) =>
        platform?.os === 'linux' && platform.architecture === arch
    )
    if (!match) throw new Error(`${name} has no linux/${arch} image`)
    manifest = await (await get(`manifests/${match.digest}`, MANIFESTS)).json()
  }
  return {
    config: await (await get(`blobs/${manifest.config.digest}`)).json(),
    layers: manifest.layers.map(({ digest, size: download }) => ({
      download,
      read: async () =>
        Buffer.from(await (await get(`blobs/${digest}`)).arrayBuffer()),
    })),
  }
}

/** Looks in Docker first, since that is what an update there starts from. */
function open(name, arch) {
  const known = spawnSync('docker', ['image', 'inspect', name], {
    stdio: 'ignore',
  })
  return known.status === 0 ? saved(name) : published(name, arch)
}

/** Unpacks a layer, checks it against the image's record of it, measures it. */
async function measure(layer, id, step) {
  const packed = await layer.read()
  const isGzip = packed[0] === 0x1f && packed[1] === 0x8b
  const tar = isGzip ? await promisify(gunzip)(packed) : packed
  const hash = createHash('sha256').update(tar).digest('hex')
  if (id !== `sha256:${hash}`) throw new Error(`Can't read the layer ${id}`)
  const all = [...entries(tar)]
  const files = all
    .filter((entry) => entry.isFile)
    .sort((a, b) => b.bytes - a.bytes)
  return {
    id,
    step: step.replace(/ # buildkit$/, '').slice(0, 60),
    files: files.length,
    largest: files[0]?.name.split('/').pop() ?? '',
    times: new Set(all.map((entry) => entry.time)),
    disk: sum(files.map((entry) => entry.bytes)),
    // At this level the result is within 1% of what BuildKit publishes.
    download:
      layer.download ?? (await promisify(gzip)(tar, { level: 5 })).length,
  }
}

const hostArch = process.arch === 'x64' ? 'amd64' : process.arch
const { config, layers: sources } = await open(image, hostArch)
const arch = config.architecture
const steps = config.history.filter((step) => !step.empty_layer)
const layers = await Promise.all(
  sources.map((layer, index) =>
    measure(
      layer,
      config.rootfs.diff_ids[index],
      steps[index]?.created_by ?? 'unknown'
    )
  )
)
const disk = sum(layers.map((layer) => layer.disk))
const download = sum(layers.map((layer) => layer.download))

// What an update downloads: the layers that are new. Docker's classic image
// store, which version 29 replaced for new installations only, also downloads
// every layer above the first new one again.
let update
if (older) {
  try {
    const ids = new Set((await open(older, arch)).config.rootfs.diff_ids)
    const isNew = layers.map((layer) => !ids.has(layer.id))
    const first = isNew.indexOf(true)
    const total = (chosen) =>
      sum(layers.filter(chosen).map((layer) => layer.download))
    update = {
      isNew,
      bytes: total((_, index) => isNew[index]),
      classic: total((_, index) => first !== -1 && index >= first),
    }
  } catch (error) {
    console.error(`Can't compare with ${older}: ${error.message}`)
  }
}

const code = (text) => (text ? `\`${text.replaceAll('|', '\\|')}\`` : '')
const table = [
  ['Layer', 'Largest file', 'Files', 'On disk', 'Download', 'New'],
  [':---', ':---', '---:', '---:', '---:', ':---:'],
  ...layers.map((layer, index) => [
    code(layer.step),
    code(layer.largest),
    layer.files,
    size(layer.disk),
    size(layer.download),
    update?.isNew[index] ? 'yes' : '',
  ]),
]
// Nothing is new without an older image to compare with.
if (!update) for (const cells of table) cells.pop()

const report = [
  `### Image size: ${size(download)} to download, ${size(disk)} on disk (linux/${arch})`,
  '',
  ...table.map((cells) => `| ${cells.join(' | ')} |`),
  '',
]
if (update) {
  const [bytes, classic] = [update.bytes, update.classic].map(size)
  const other =
    classic === bytes ? '' : `, or ${classic} into Docker's classic image store`
  report.push(`An update from \`${older}\` downloads ${bytes}${other}.`, '')
}

const problems = []
const budget = BUDGETS[arch]
if (budget && (download > budget.download * 1e6 || disk > budget.disk * 1e6)) {
  problems.push(
    `The image is over its budget for ${arch}, ${budget.download} MB to download and ${budget.disk} MB on disk. The budgets are in scripts/docker/size.mjs.`
  )
}
// Two builds of the same files give the same layer only if the files carry the
// same times, so the Dockerfile gives them all one fixed time.
const fixed = Math.min(...layers.flatMap((layer) => [...layer.times]))
const moving = layers.filter(({ times }) =>
  [...times].some((time) => time !== fixed)
)
if (moving.length) {
  problems.push(
    `Every update would download ${moving.map(({ step }) => code(step)).join(' and ')} again, because some files there have the time of the build instead of the fixed time that the Dockerfile gives the others.`
  )
}
report.push(...problems.flatMap((text) => [`**${text}**`, '']))

console.log(report.join('\n'))
const { GITHUB_STEP_SUMMARY } = process.env
if (GITHUB_STEP_SUMMARY) {
  appendFileSync(GITHUB_STEP_SUMMARY, `${report.join('\n')}\n`)
}
if (problems.length) process.exitCode = 1
