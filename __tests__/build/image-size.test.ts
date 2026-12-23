import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { type Server, createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const script = path.resolve(__dirname, '../../scripts/docker/size.mjs')
const arch = process.arch === 'x64' ? 'amd64' : process.arch
const FIXED_TIME = 1_767_225_600

interface Entry {
  name: string
  data?: Buffer
  /** What the header says, for a file too large to write out in a test. */
  bytes?: number
  time?: number
  type?: string
}

/** A tar archive with only the header fields that the script reads. */
function tar(entries: Entry[]) {
  const blocks = entries.flatMap(
    ({
      name,
      data = Buffer.alloc(0),
      bytes,
      time = FIXED_TIME,
      type = '0',
    }) => {
      const header = Buffer.alloc(512)
      const octal = (value: number) => value.toString(8).padStart(11, '0')
      header.write(name, 0)
      header.write(octal(bytes ?? data.length), 124)
      header.write(octal(time), 136)
      header.write(type, 156)
      return [header, data, Buffer.alloc((512 - (data.length % 512)) % 512)]
    }
  )
  return Buffer.concat([...blocks, Buffer.alloc(1024)])
}

const sha256 = (data: Buffer) =>
  `sha256:${createHash('sha256').update(data).digest('hex')}`
const imageConfig = (layers: Buffer[]) =>
  Buffer.from(
    JSON.stringify({
      architecture: arch,
      history: [
        { created_by: 'ENV PORT=3000', empty_layer: true },
        ...layers.map((_, index) => ({
          created_by: `COPY /layer/${index}/ / # buildkit`,
        })),
      ],
      rootfs: { diff_ids: layers.map(sha256) },
    })
  )

let folder = ''

/** Gives an image to the `docker` that the script finds in these tests. */
function store(name: string, layers: Buffer[], packed = false) {
  const archive = tar([
    { name: 'config.json', data: imageConfig(layers) },
    ...layers.map((layer, index) => ({
      name: `${index}.tar`,
      data: packed ? gzipSync(layer) : layer,
    })),
    {
      name: 'manifest.json',
      data: Buffer.from(
        JSON.stringify([
          {
            Config: 'config.json',
            Layers: layers.map((_, index) => `${index}.tar`),
          },
        ])
      ),
    },
  ])
  writeFileSync(path.join(folder, `${name}.tar`), archive)
}

/** Runs the script and gives what it printed. */
async function report(...args: string[]) {
  const child = spawn(process.execPath, [script, ...args], {
    env: {
      ...process.env,
      PATH: `${folder}${path.delimiter}${process.env.PATH}`,
      GITHUB_STEP_SUMMARY: '',
    },
  })
  let output = ''
  child.stdout.on('data', (data) => (output += data))
  child.stderr.on('data', (data) => (output += data))
  const status = await new Promise((resolve) => child.on('close', resolve))
  return { status, output }
}

const runtime = tar([
  { name: 'usr/', type: '5' },
  { name: 'usr/bun', data: Buffer.alloc(3_000_000, 'runtime') },
])
const libraries = tar([
  { name: 'lib/small.so', data: Buffer.alloc(1000, 'small') },
  { name: 'lib/large.so', data: Buffer.alloc(2_000_000, 'large') },
])
const app = tar([{ name: 'app/index.mjs', data: Buffer.alloc(1000, 'app') }])

beforeAll(() => {
  folder = mkdtempSync(path.join(tmpdir(), 'flare-image-size-'))
  const docker = path.join(folder, 'docker')
  writeFileSync(
    docker,
    `#!/bin/sh
case $1 in
  image) test -f '${folder}'/"$3.tar" ;;
  save) cat '${folder}'/"$2.tar" ;;
esac
`
  )
  chmodSync(docker, 0o755)
})

afterAll(() => {
  if (folder) rmSync(folder, { recursive: true, force: true })
})

describe('the size of the Docker image', () => {
  it('is the same from both kinds of image store', async () => {
    store('classic', [runtime, libraries, app])
    store('containerd', [runtime, libraries, app], true)
    const classic = await report('classic')
    expect(classic.status).toBe(0)
    expect(classic.output).toContain(`5.0 MB on disk (linux/${arch})`)
    expect(classic.output).toMatch(
      /\| `COPY \/layer\/1\/ \/` \| `large\.so` \| 2 \| 2\.0 MB \| [\d.]+ kB \|\n/
    )
    expect(await report('containerd')).toEqual(classic)
  })

  it('says what an update downloads', async () => {
    const changed = (name: string) =>
      tar([{ name, data: Buffer.alloc(4000, 'changed') }])
    store('old', [runtime, libraries, app])
    store('new-app', [runtime, libraries, changed('app/index.mjs')], true)
    store('new-runtime', [changed('usr/bun'), libraries, app])

    const same = await report('old', '--since', 'old')
    expect(same.output).toContain('An update from `old` downloads 0.0 kB.')
    const newApp = await report('new-app', '--since', 'old')
    expect(newApp.output).toMatch(/An update from `old` downloads 0\.\d kB\.\n/)
    expect(newApp.output.match(/\| yes \|/g)).toHaveLength(1)
    const newRuntime = await report('new-runtime', '--since', 'old')
    expect(newRuntime.output).toMatch(
      /downloads 0\.\d kB, or \d+\.\d kB into Docker's classic image store\./
    )
  })

  it('fails over the budget', async () => {
    store('large', [tar([{ name: 'usr/llvm.so', bytes: 451e6 }]), app])
    const { status, output } = await report('large')
    expect(status).toBe(1)
    expect(output).toContain(`The image is over its budget for ${arch}`)
  })

  it('fails when the files of a layer have the time of the build', async () => {
    store('moving', [
      runtime,
      tar([{ name: 'app/index.mjs', time: FIXED_TIME + 60 }]),
      // The note in front of a long name has no time of its own.
      tar([
        { name: 'PaxHeaders.0/app', type: 'x', time: 0 },
        { name: 'app/a' },
      ]),
    ])
    const { status, output } = await report('moving')
    expect(status).toBe(1)
    expect(output).toContain(
      'Every update would download `COPY /layer/1/ /` again,'
    )
  })

  it('reads a published image from its registry', async () => {
    const layers = [runtime, app]
    const blobs = [
      imageConfig(layers),
      ...layers.map((layer) => gzipSync(layer)),
    ]
    const [config, ...packed] = blobs.map((blob) => ({
      digest: sha256(blob),
      size: blob.length,
    }))
    const manifest = Buffer.from(JSON.stringify({ config, layers: packed }))
    const index = {
      manifests: [
        {
          digest: 'sha256:other',
          platform: { os: 'linux', architecture: '?' },
        },
        {
          digest: sha256(manifest),
          platform: { os: 'linux', architecture: arch },
        },
      ],
    }
    const answers = new Map<string, Buffer>([
      ['/v2/flare/manifests/3.3.0', Buffer.from(JSON.stringify(index))],
      [`/v2/flare/manifests/${sha256(manifest)}`, manifest],
      ...blobs.map((blob): [string, Buffer] => [
        `/v2/flare/blobs/${sha256(blob)}`,
        blob,
      ]),
    ])
    const registry: Server = createServer((request, response) => {
      const url = new URL(request.url!, 'http://registry')
      if (url.pathname === '/token') {
        expect(url.searchParams.get('scope')).toBe('repository:flare:pull')
        response.end(JSON.stringify({ token: 'anyone' }))
      } else if (request.headers.authorization !== 'Bearer anyone') {
        const realm = `http://${request.headers.host}/token`
        response.writeHead(401, {
          'www-authenticate': `Bearer realm="${realm}",service="registry",scope="repository:flare:pull"`,
        })
        response.end()
      } else {
        const answer = answers.get(url.pathname)
        response.writeHead(answer ? 200 : 404).end(answer)
      }
    })
    await new Promise<void>((resolve) => registry.listen(0, resolve))
    try {
      const { port } = registry.address() as AddressInfo
      store('built', layers)
      const name = `localhost:${port}/flare`
      const published = await report(`${name}:3.3.0`, '--since', 'built')
      expect(published).toMatchObject({ status: 0 })
      expect(published.output).toContain(
        'An update from `built` downloads 0.0 kB.'
      )
      const missing = await report('built', '--since', `${name}:3.2.0`)
      expect(missing).toMatchObject({ status: 0 })
      expect(missing.output).toContain(
        `Can't compare with ${name}:3.2.0: ${name}:3.2.0: manifests/3.2.0 gave 404`
      )
    } finally {
      registry.close()
      registry.closeAllConnections()
    }
  })
})
