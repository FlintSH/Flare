import { build } from 'esbuild'
import { readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { brotliCompress, gzip, constants as zlibConstants } from 'node:zlib'

const brotliCompressAsync = promisify(brotliCompress)
const gzipAsync = promisify(gzip)

const COMPRESSIBLE_EXTENSIONS = new Set([
  '.js',
  '.mjs',
  '.css',
  '.svg',
  '.json',
  '.webmanifest',
])
const MIN_COMPRESS_BYTES = 1024

async function precompressClientAssets(assetsDir) {
  let entries
  try {
    entries = await readdir(assetsDir, { withFileTypes: true })
  } catch {
    return 0
  }

  let count = 0
  await Promise.all(
    entries.map(async (entry) => {
      if (!entry.isFile()) return
      const ext = path.extname(entry.name).toLowerCase()
      if (!COMPRESSIBLE_EXTENSIONS.has(ext)) return

      const filePath = path.join(assetsDir, entry.name)
      const info = await stat(filePath)
      if (info.size < MIN_COMPRESS_BYTES) return

      const raw = await readFile(filePath)
      const [br, gz] = await Promise.all([
        brotliCompressAsync(raw, {
          params: {
            [zlibConstants.BROTLI_PARAM_QUALITY]: 6,
            [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
          },
        }),
        gzipAsync(raw, { level: 9 }),
      ])

      const writes = []
      if (br.length < raw.length) {
        writes.push(writeFile(`${filePath}.br`, br))
      }
      if (gz.length < raw.length) {
        writes.push(writeFile(`${filePath}.gz`, gz))
      }
      if (writes.length > 0) {
        await Promise.all(writes)
        count += 1
      }
    })
  )

  return count
}

const started = performance.now()

const serverOutDir = path.resolve(process.cwd(), 'dist', 'server')
await rm(serverOutDir, { recursive: true, force: true })

await build({
  entryPoints: { index: 'server/index.ts' },
  outdir: 'dist/server',
  outExtension: { '.js': '.mjs' },
  chunkNames: 'chunks/[name]-[hash]',
  splitting: true,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  packages: 'external',
  sourcemap: true,
  tsconfig: 'tsconfig.json',
  logLevel: 'info',
})

const compressedCount = await precompressClientAssets(
  path.resolve(process.cwd(), 'dist', 'client', 'assets')
)

const elapsedMs = Math.round(performance.now() - started)
console.log(
  `Built server bundle and precompressed ${compressedCount} client assets in ${elapsedMs}ms`
)
