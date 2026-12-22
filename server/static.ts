import { createHash } from 'node:crypto'
import { type Stats, createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'

import { getBuiltAssetFile } from './html/manifest'

const gunzipAsync = promisify(gunzip)

const MIME_TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.otf': 'font/otf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
}

export const DIST_CLIENT_DIR = path.resolve(process.cwd(), 'dist', 'client')
export const DIST_ASSETS_DIR = path.join(DIST_CLIENT_DIR, 'assets')
export const PUBLIC_DIR = path.resolve(process.cwd(), 'public')

function contentTypeFor(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase()
  return MIME_TYPES[ext] ?? 'application/octet-stream'
}

function resolveSafePath(rootDir: string, relativePath: string): string | null {
  if (!relativePath || relativePath.includes('\0')) return null
  let decoded: string
  try {
    decoded = decodeURIComponent(relativePath)
  } catch {
    return null
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null

  const normalized = path.posix.normalize(`/${decoded}`).replace(/^\/+/, '')
  if (!normalized || normalized.startsWith('..')) return null

  const fullPath = path.resolve(rootDir, normalized)
  const rootPrefix = rootDir.endsWith(path.sep)
    ? rootDir
    : `${rootDir}${path.sep}`
  if (fullPath !== rootDir && !fullPath.startsWith(rootPrefix)) return null
  return fullPath
}

const PRECOMPRESSED_EXTENSIONS = new Set([
  '.css',
  '.js',
  '.json',
  '.mjs',
  '.svg',
  '.webmanifest',
])

function contentTag(content: Buffer): string {
  const hash = createHash('sha256').update(content).digest('base64url')
  return `W/"${hash.slice(0, 22)}"`
}

/** Changes with the file, as far as its size and time tell. */
function versionOf(stats: Stats): string {
  return `${stats.size}-${stats.mtimeMs}`
}

const etags = new Map<string, { version: string; etag: string }>()

/**
 * Tags a file by its content. The Docker image gives all its files one fixed
 * time, so a tag of size and time would tell a browser that its old copy is
 * still good when a new file happens to be as large. For the same reason no
 * `Last-Modified` is sent. A file is read once, and again after it changes.
 */
async function etagOf(filePath: string, stats: Stats): Promise<string> {
  const version = versionOf(stats)
  const known = etags.get(filePath)
  if (known?.version === version) return known.etag
  const etag = contentTag(await readFile(filePath))
  etags.set(filePath, { version, etag })
  return etag
}

function acceptedEncodings(header: string | null): Set<string> {
  const result = new Set<string>()
  if (!header) return result
  for (const part of header.split(',')) {
    const [rawName, ...params] = part.trim().toLowerCase().split(';')
    if (!rawName) continue
    const qParam = params.find((p) => p.trim().startsWith('q='))
    if (qParam && Number.parseFloat(qParam.trim().slice(2)) === 0) continue
    result.add(rawName)
  }
  return result
}

/** The regular file at a path, or null when there is none. */
async function findFile(
  filePath: string
): Promise<{ filePath: string; fileStat: Stats } | null> {
  try {
    const fileStat = await stat(filePath)
    return fileStat.isFile() ? { filePath, fileStat } : null
  } catch {
    return null
  }
}

async function resolvePrecompressedVariant(
  fullPath: string,
  acceptEncoding: string | null
): Promise<{
  filePath: string
  fileStat: Stats
  encoding: 'br' | 'gzip'
} | null> {
  const ext = path.extname(fullPath).toLowerCase()
  if (!PRECOMPRESSED_EXTENSIONS.has(ext)) return null

  const accepted = acceptedEncodings(acceptEncoding)
  const candidates: Array<{ ext: string; encoding: 'br' | 'gzip' }> = []
  if (accepted.has('br')) candidates.push({ ext: '.br', encoding: 'br' })
  if (accepted.has('gzip')) candidates.push({ ext: '.gz', encoding: 'gzip' })

  for (const { ext, encoding } of candidates) {
    const file = await findFile(`${fullPath}${ext}`)
    if (file) return { ...file, encoding }
  }
  return null
}

interface UnpackedFile {
  version: string
  etag: string
  bytes: Buffer<ArrayBuffer>
}

const unpackedFiles = new Map<string, UnpackedFile>()

/**
 * The build keeps scripts and styles only as gzip and Brotli. A client that
 * takes neither gets the gzip file unpacked. That is done once per file, since
 * a proxy that strips `Accept-Encoding` makes every visitor such a client. Only
 * files of the build are kept, less than 4 MB if all of them are asked for.
 */
async function unpackFile(fullPath: string): Promise<UnpackedFile | null> {
  if (!PRECOMPRESSED_EXTENSIONS.has(path.extname(fullPath).toLowerCase()))
    return null
  const packed = await findFile(`${fullPath}.gz`)
  if (!packed) return null

  const version = versionOf(packed.fileStat)
  const known = unpackedFiles.get(fullPath)
  if (known?.version === version) return known
  const bytes = await gunzipAsync(await readFile(packed.filePath))
  const file = { version, etag: contentTag(bytes), bytes }
  unpackedFiles.set(fullPath, file)
  return file
}

/**
 * Serves a single static file from `rootDir` if it exists and is a regular
 * file. Returns `null` when missing so callers can fall through to app routes.
 */
export async function serveStaticFile(
  request: Request,
  rootDir: string,
  relativePath: string,
  cacheControl: string
): Promise<Response | null> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null

  const fullPath = resolveSafePath(rootDir, relativePath)
  if (!fullPath) return null

  const variant = await resolvePrecompressedVariant(
    fullPath,
    request.headers.get('accept-encoding')
  )
  const served =
    variant ?? (await findFile(fullPath)) ?? (await unpackFile(fullPath))
  if (!served) return null

  const etag =
    'bytes' in served
      ? served.etag
      : await etagOf(served.filePath, served.fileStat)
  const headers: Record<string, string> = {
    'Content-Type': contentTypeFor(fullPath),
    'Cache-Control': cacheControl,
    ETag: etag,
    'X-Content-Type-Options': 'nosniff',
  }
  if (PRECOMPRESSED_EXTENSIONS.has(path.extname(fullPath).toLowerCase())) {
    headers.Vary = 'Accept-Encoding'
  }
  if (variant) {
    headers['Content-Encoding'] = variant.encoding
  }

  const ifNoneMatch = request.headers.get('if-none-match')
  if (
    ifNoneMatch &&
    ifNoneMatch.split(',').some((tag) => tag.trim() === etag)
  ) {
    return new Response(null, { status: 304, headers })
  }

  headers['Content-Length'] = String(
    'bytes' in served ? served.bytes.length : served.fileStat.size
  )
  if (request.method === 'HEAD') {
    return new Response(null, { status: 200, headers })
  }
  if ('bytes' in served) {
    return new Response(served.bytes, { status: 200, headers })
  }

  if (typeof Bun !== 'undefined') {
    return new Response(Bun.file(served.filePath), { status: 200, headers })
  }

  const stream = createReadStream(served.filePath)
  const webStream = Readable.toWeb(
    stream
  ) as unknown as ReadableStream<Uint8Array>
  return new Response(webStream, { status: 200, headers })
}

/**
 * Attempts to serve built Vite client assets (`/assets/*`) or public static
 * files (`/fonts/*`, `/logos/*`, `/icon.svg`, `/video-poster.png`).
 */
const PUBLIC_STATIC_FILES = new Set([
  '/banner.png',
  '/hyprland.svg',
  '/icon.svg',
  '/video-poster.png',
  '/wayland.svg',
])

// Flare 3.1 and 3.2 served the two WOFF2 files here too. They now come from
// the build's copy, or from the source file in dev.
const EARLIER_FONT_ADDRESSES = new Map([
  ['/fonts/inter/Inter-latin.woff2', 'app/fonts/Inter-latin.woff2'],
  ['/fonts/inter/Inter-other.woff2', 'app/fonts/Inter-other.woff2'],
])

export async function serveStaticAsset(
  request: Request,
  pathname: string
): Promise<Response | null> {
  if (pathname.startsWith('/assets/')) {
    return serveStaticFile(
      request,
      DIST_ASSETS_DIR,
      pathname.slice('/assets/'.length),
      'public, max-age=31536000, immutable'
    )
  }

  // Fonts that custom CSS may load by name. A later release can replace one
  // under the same name, so they are not cached for good; pages load their
  // fonts from `/assets/` under hashed names.
  if (pathname.startsWith('/fonts/')) {
    const source = EARLIER_FONT_ADDRESSES.get(pathname)
    if (source) {
      const built = getBuiltAssetFile(source)
      return serveStaticFile(
        request,
        built ? DIST_CLIENT_DIR : process.cwd(),
        built ?? source,
        'public, max-age=86400'
      )
    }
    return serveStaticFile(
      request,
      PUBLIC_DIR,
      pathname.slice(1),
      'public, max-age=86400'
    )
  }

  if (PUBLIC_STATIC_FILES.has(pathname) || pathname.startsWith('/logos/')) {
    return serveStaticFile(
      request,
      PUBLIC_DIR,
      pathname.slice(1),
      'public, max-age=86400'
    )
  }

  return null
}
