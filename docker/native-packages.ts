// Writes the node_modules folder of the Docker image:
//
//   bun docker/native-packages.ts OUT
//
// Every other package is part of the server bundle. sharp and onnxruntime-node
// can't be, because they load native libraries from their own folders. Only
// what these two load at run time is copied: no install scripts, sources,
// types, docs or other platforms. A missing file stops the build, and so does
// a package that doesn't load from OUT alone.
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readdir, stat } from 'node:fs/promises'
import path from 'node:path'

const { arch } = process
const target = process.argv[2]
if (!target) throw new Error('Usage: bun docker/native-packages.ts OUT')

const source = path.resolve('node_modules')
const out = path.resolve(target)

// Whatever is missing from OUT would be loaded from such a folder in the check
// below, and only fail in the image.
for (let dir = path.dirname(out); dir !== path.dirname(dir);) {
  dir = path.dirname(dir)
  if (existsSync(path.join(dir, 'node_modules'))) {
    throw new Error(
      `OUT can't be below ${dir}, which has a node_modules folder.`
    )
  }
}

let bytes = 0

/** Copies one file, named by its path in node_modules. */
async function copy(file: string) {
  const to = path.join(out, file)
  await mkdir(path.dirname(to), { recursive: true })
  await copyFile(path.join(source, file), to)
  bytes += (await stat(to)).size
}

// The bundler follows the imports, so the list of scripts stays right when a
// package changes. It writes nothing here.
const scripts = await Bun.build({
  entrypoints: ['sharp', 'onnxruntime-node'].map((name) =>
    Bun.resolveSync(name, process.cwd())
  ),
  target: 'bun',
  external: ['*.node'],
  metafile: true,
})
const files = Object.keys(scripts.metafile!.inputs).map((file) =>
  path.relative(source, path.resolve(file))
)

// The native files are found by a name that is put together at run time.
const native = [
  `@img/sharp-linux-${arch}/index.cjs`,
  `@img/sharp-linux-${arch}/lib/*.node`,
  `@img/sharp-libvips-linux-${arch}/lib/libvips-cpp.so.*`,
  `onnxruntime-node/bin/napi-v6/linux/${arch}/onnxruntime_binding.node`,
  `onnxruntime-node/bin/napi-v6/linux/${arch}/libonnxruntime.so.1`,
]
for (const pattern of native) {
  const found = await Array.fromAsync(new Bun.Glob(pattern).scan(source))
  if (found.length !== 1) {
    throw new Error(
      `Expected one node_modules/${pattern}, found ${found.length}.`
    )
  }
  files.push(found[0])
}

for (const file of files) await copy(file)

const packages = new Set(
  files.map((file) => /^(?:@[^/]+\/)?[^/]+/.exec(file)![0])
)
for (const name of packages) {
  // sharp reads its own, so it is among the scripts already.
  if (!files.includes(`${name}/package.json`)) {
    await copy(`${name}/package.json`)
  }
  const names = await readdir(path.join(source, name))
  const licences = names.filter((file) => /^(?:licen[cs]e|notice)/i.test(file))
  // A package without a licence file says in its README which ones apply.
  const readme = names.filter((file) => /^readme/i.test(file))
  for (const file of licences.length > 0 ? licences : readme) {
    await copy(`${name}/${file}`)
  }
}

// Resizes an image and runs a model of a single Identity node.
const CHECK = `
  import sharp from 'sharp'
  import ort from 'onnxruntime-node'

  const image = await sharp({
    create: { width: 8, height: 8, channels: 3, background: 'red' },
  }).resize({ width: 4 }).webp().toBuffer()
  const { format, width } = await sharp(image).metadata()
  if (format !== 'webp' || width !== 4) throw new Error('sharp made a wrong image')

  const session = await ort.InferenceSession.create(Buffer.from(
    'CAg6NwoQCgF4EgF5IghJZGVudGl0eRIBZ1oPCgF4EgoKCAgBEgQKAggBYg8KAXkSCgoICAESBAoCCAFCAhAN',
    'base64'
  ))
  const { y } = await session.run({ x: new ort.Tensor('float32', [4.5], [1]) })
  if (y.data[0] !== 4.5) throw new Error('onnxruntime gave a wrong answer')
`
const check = Bun.spawnSync([process.execPath, '--no-install', '-e', CHECK], {
  cwd: path.dirname(out),
  stdout: 'inherit',
  stderr: 'inherit',
})
if (!check.success) throw new Error(`The packages in ${out} don't work.`)

console.log(
  `Copied ${packages.size} packages for linux/${arch}, ${(bytes / 1e6).toFixed(1)} MB, to ${out}`
)
