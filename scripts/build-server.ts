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

async function precompressClientAssets(assetsDir: string): Promise<number> {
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

      const writes: Array<Promise<void>> = []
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
process.env.NODE_ENV = 'production'

const serverOutDir = path.resolve(process.cwd(), 'dist', 'server')
await rm(serverOutDir, { recursive: true, force: true })

const result = await Bun.build({
  entrypoints: ['server/index.ts'],
  outdir: 'dist/server',
  target: 'bun',
  format: 'esm',
  packages: 'external',
  splitting: true,
  naming: {
    entry: '[name].mjs',
    chunk: 'chunks/[name]-[hash].mjs',
  },
  sourcemap: 'linked',
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
  },
})

if (!result.success) {
  for (const log of result.logs) {
    console.error(log)
  }
  process.exit(1)
}

const compressedCount = await precompressClientAssets(
  path.resolve(process.cwd(), 'dist', 'client', 'assets')
)

const elapsedMs = Math.round(performance.now() - started)
console.log(
  `Built server bundle and precompressed ${compressedCount} client assets in ${elapsedMs}ms`
)
