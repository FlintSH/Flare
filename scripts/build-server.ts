import { existsSync } from 'node:fs'
import { readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { brotliCompress, constants as zlibConstants } from 'node:zlib'

import { CHILD_SCRIPTS } from '../lib/runtime/child-scripts'
import { checkStartImports } from './start-imports'

const brotliCompressAsync = promisify(brotliCompress)

const SERVER_DIR = path.join('dist', 'server')

const MIN_COMPRESS_BYTES = 1024

/** What Flare loads from node_modules while it runs. */
const EXTERNAL = ['sharp', 'onnxruntime-node', 'vite']

const DEFINE = {
  'process.env.NODE_ENV': JSON.stringify('production'),
  CHILD_SCRIPTS_DIR: JSON.stringify(SERVER_DIR),
}

async function precompressClientAssets(assetsDir: string): Promise<number> {
  const entries = await readdir(assetsDir, { withFileTypes: true })
  let count = 0
  await Promise.all(
    entries.map(async (entry) => {
      if (!entry.isFile() || !/\.(js|css)$/.test(entry.name)) return

      const filePath = path.join(assetsDir, entry.name)
      const info = await stat(filePath)
      if (info.size < MIN_COMPRESS_BYTES) return

      // Both at their strongest: this runs once a build, and what it saves is
      // saved on every download, of the app as well as of a page.
      const raw = await readFile(filePath)
      const br = await brotliCompressAsync(raw, {
        params: {
          [zlibConstants.BROTLI_PARAM_QUALITY]:
            zlibConstants.BROTLI_MAX_QUALITY,
          [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
          [zlibConstants.BROTLI_PARAM_SIZE_HINT]: raw.length,
        },
      })
      const gz = Bun.gzipSync(raw, { library: 'libdeflate', level: 12 })
      if (br.length >= raw.length || gz.length >= raw.length) return

      await writeFile(`${filePath}.br`, br)
      await writeFile(`${filePath}.gz`, gz)
      // The server unpacks the gzip file for a client that takes neither.
      await rm(filePath)
      count += 1
    })
  )

  return count
}

/** The files that went into the bundles. */
const bundled = new Set<string>()

/** The server's entry files, which share chunks. */
const serverEntries: string[] = []

/**
 * Bundles every package into the output, so it runs without node_modules.
 * What stays out: `sharp` and `onnxruntime-node`, which load native libraries
 * from their own folders, and Vite, which only development imports.
 */
async function bundle(
  options: Pick<Bun.BuildConfig, 'entrypoints' | 'naming' | 'splitting'>
) {
  const result = await Bun.build({
    ...options,
    outdir: SERVER_DIR,
    target: 'bun',
    format: 'esm',
    external: EXTERNAL,
    // Names stay as they are written: logs and error handling read the names
    // of classes, and the names a source map would have to restore take more
    // room than short ones save.
    minify: { whitespace: true, syntax: true, keepNames: true },
    sourcemap: 'linked',
    metafile: true,
    define: DEFINE,
  })
  if (!result.success) {
    for (const log of result.logs) {
      console.error(log)
    }
    process.exit(1)
  }
  checkStartImports(options.entrypoints, result.metafile!)
  for (const file of Object.keys(result.metafile!.inputs)) bundled.add(file)
  if (options.splitting) serverEntries.push(...options.entrypoints)

  // A stack trace needs only the positions from a map, and the copies of the
  // source files in it are three quarters of its size. Bun doesn't read a map
  // that lacks them, and prints up to 1024 characters of the bundle with an
  // uncaught error when one is empty, so each becomes a space.
  await Promise.all(
    result.outputs
      .filter((output) => output.kind === 'sourcemap')
      .map(async (output) => {
        const map = await output.json()
        map.sourcesContent = map.sources.map(() => ' ')
        await writeFile(output.path, JSON.stringify(map))
      })
  )
}

/**
 * Compiles the server into the image's Bun, as bytecode: it then starts without
 * parsing its code, and unused code stays in the file instead of in memory.
 * One line takes the place of each bundle and starts the compiled one, so
 * commands, links and files mounted over it work as with a bundle.
 */
async function compileIntoBun(folder: string) {
  // The compiled code has no folder of its own. In the image it is Flare's.
  const define = {
    ...DEFINE,
    'import.meta.dirname': JSON.stringify(path.join('/app', SERVER_DIR)),
  }
  const { exitCode } = Bun.spawnSync(
    [
      'docker/bun.sh',
      folder,
      ...serverEntries,
      '--bytecode',
      // Cache each module. Parsing nested functions on first use instead of
      // compiling them here saves 7 MB in the amd64 image.
      '--bytecode-depth=0',
      '--format=esm',
      '--splitting',
      '--sourcemap=linked',
      '--minify-whitespace',
      '--minify-syntax',
      '--keep-names',
      ...EXTERNAL.map((name) => `--external=${name}`),
      ...Object.entries(define).map(
        ([key, value]) => `--define=${key}=${value}`
      ),
    ],
    { stdout: 'inherit', stderr: 'inherit' }
  )
  if (exitCode !== 0) process.exit(1)

  await rm(path.join(SERVER_DIR, 'chunks'), { recursive: true })
  for (const entry of serverEntries) {
    const { dir, name } = path.parse(entry)
    const bundle = path.join(SERVER_DIR, `${name}.mjs`)
    await rm(`${bundle}.map`)
    await writeFile(bundle, `import '/$bunfs/root/${dir}/${name}.js'\n`)
  }
}

/**
 * Lists the bundled packages where people and programs look for them. Their
 * licences ask to be kept with every copy of the code; packages with the same
 * text share it. Security scanners find a package by its package.json.
 */
async function listPackages() {
  const folders = new Set<string>()
  for (const file of bundled) {
    const folder = /^.*node_modules\/(?:@[^/]+\/)?[^/.][^/]*/.exec(file)?.[0]
    if (folder) folders.add(folder)
  }
  const packages = new Map<string, string[]>()
  for (const folder of [...folders].sort()) {
    const { name, version, license } = await Bun.file(
      path.join(folder, 'package.json')
    ).json()
    const files = (await readdir(folder))
      .filter((file) => /^(?:licen[cs]e|notice)/i.test(file))
      .sort()
    const texts = await Promise.all(
      files.map((file) => readFile(path.join(folder, file), 'utf8'))
    )
    const text = texts.join('\n').trim() || `License: ${license}`
    packages.set(text, [...(packages.get(text) ?? []), `${name} ${version}`])
    // From node_modules on, because a checkout can have that folder elsewhere.
    const place = folder.slice(folder.indexOf('node_modules/'))
    await Bun.write(
      path.join(SERVER_DIR, place, 'package.json'),
      JSON.stringify({ name, version, license })
    )
  }
  await writeFile(
    path.join(SERVER_DIR, 'licenses.txt'),
    [...packages]
      .map(([text, names]) => `${names.join('\n')}\n\n${text}\n`)
      .join(`\n${'-'.repeat(80)}\n\n`)
  )
}

/**
 * Start tsc before loading Vite. Its first run needs several GB on its own,
 * so only overlap an incremental check on a machine that can fit both.
 */
async function buildClient() {
  const checking =
    process.env.FLARE_SKIP_BUILD_TYPECHECK === '1'
      ? undefined
      : Bun.spawn(['bun', '--bun', 'x', 'tsc', '--noEmit'], {
          stdio: ['inherit', 'inherit', 'inherit'],
        }).exited
  const minimum = 8 * 1024 ** 3
  const parallel =
    availableParallelism() > 1 &&
    process.availableMemory() >= minimum &&
    (process.constrainedMemory() || Infinity) >= minimum &&
    existsSync('tsconfig.tsbuildinfo')

  async function checkTypes() {
    if (checking && (await checking) !== 0)
      throw new Error('Type checking failed')
  }

  if (!parallel) await checkTypes()
  try {
    const { build } = await import('vite')
    // buildEnd runs before Vite empties dist/client. A failed check must
    // leave the previous build in place.
    await build({
      plugins: [{ name: 'flare:check-types', buildEnd: checkTypes }],
    })
  } finally {
    // Let tsc finish writing its incremental file even if Vite failed to load.
    await checking
  }
}

const withClient = process.argv[2] === '--build-client'
if (withClient) await buildClient()

const started = performance.now()
process.env.NODE_ENV = 'production'

await rm(SERVER_DIR, { recursive: true, force: true })

await bundle({
  entrypoints: ['server/index.ts', 'server/prepare.ts', 'server/start.ts'],
  splitting: true,
  naming: { entry: '[name].mjs', chunk: 'chunks/[name]-[hash].mjs' },
})
// One file each, so a child process reads none of the server's code.
await bundle({
  entrypoints: [...CHILD_SCRIPTS],
  naming: { entry: '[name].mjs' },
})
await listPackages()

// The Dockerfile names a folder for the image's Bun.
const bunFolder = process.argv[withClient ? 3 : 2]
if (bunFolder) await compileIntoBun(bunFolder)

const compressedCount = await precompressClientAssets(
  path.join('dist', 'client', 'assets')
)

const elapsedMs = Math.round(performance.now() - started)
console.log(
  `Built server bundle and precompressed ${compressedCount} client assets in ${elapsedMs}ms`
)
