import { promisify } from 'node:util'
import { gzip, gzipSync } from 'node:zlib'

const gzipAsync = promisify(gzip)

/**
 * What Flare compresses here: the pages it renders and its JSON answers. Text
 * files shown in the browser are packed where they are read.
 */
const COMPRESSED_TYPES = new Set(['text/html', 'application/json'])

/** Shorter bodies go out as they are. */
export const MIN_COMPRESSED_BYTES = 1024

/**
 * Longer bodies are compressed on a worker thread, so they don't hold up
 * other requests. Gzip takes about 0.3 ms for 64 KiB on the main thread;
 * handing it to a thread adds about 0.15 ms, more than a short body costs.
 */
const SYNC_GZIP_BYTES = 64 * 1024

/**
 * Longer bodies go out as they are: gzip takes about 5 ms for 1 MiB, about as
 * long as Flare takes to render a share page. An archive's whole listing is
 * packed once for all its readers instead.
 */
export const MAX_COMPRESSED_BYTES = 1024 ** 2

const NO_TRANSFORM = /(?:^|,)\s*no-transform\s*(?:,|$)/i

/**
 * Whether the answer is one Flare compresses for a client that accepts gzip:
 * a page or JSON answer that isn't a file's bytes or an export (they carry
 * `Content-Disposition`), a range, already encoded, or marked `no-transform`.
 * HTML and JSON answers are built in memory; a streamed one sends
 * `no-transform` to stay a stream.
 */
function compressible(response: Response): boolean {
  const { headers } = response
  const type = headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
  const encoding = headers.get('content-encoding')?.trim().toLowerCase()
  const ranges = headers.get('accept-ranges')?.trim().toLowerCase()
  return (
    !!type &&
    COMPRESSED_TYPES.has(type) &&
    (!encoding || encoding === 'identity') &&
    !headers.has('content-disposition') &&
    response.status !== 206 &&
    !headers.has('content-range') &&
    (!ranges || ranges === 'none') &&
    !NO_TRANSFORM.test(headers.get('cache-control') ?? '')
  )
}

/**
 * Whether `Accept-Encoding` takes `encoding`: named, or covered by `*`, with a
 * weight above 0 and no lower than an `identity` it names (RFC 9110 §12.5.3).
 * A missing or empty header asks for the body as it is.
 */
export function acceptsEncoding(
  header: string | null,
  encoding: 'br' | 'gzip'
): boolean {
  if (!header) return false
  const weights = new Map<string, number>()
  for (const part of header.split(',')) {
    const [name, ...params] = part.split(';').map((s) => s.trim().toLowerCase())
    if (!name) continue
    const q = params.find((param) => param.startsWith('q='))
    const weight = q === undefined ? 1 : Number(q.slice(2).trim())
    weights.set(name, Number.isFinite(weight) ? weight : 0)
  }
  const weight = weights.get(encoding) ?? weights.get('*') ?? 0
  const identity = weights.get('identity')
  return weight > 0 && (identity === undefined || weight >= identity)
}

export function worthCompressing(bytes: number): boolean {
  return bytes >= MIN_COMPRESSED_BYTES && bytes <= MAX_COMPRESSED_BYTES
}

export async function gzipBytes(bytes: Uint8Array) {
  return bytes.byteLength > SYNC_GZIP_BYTES
    ? await gzipAsync(bytes)
    : gzipSync(bytes)
}

function withHeaders(
  response: Response,
  headers: Headers,
  body: BodyInit | null
) {
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

/**
 * The answer to send for `request`: a page or JSON answer of
 * `MIN_COMPRESSED_BYTES` to `MAX_COMPRESSED_BYTES`, gzipped in memory with its
 * new `Content-Length` when the client accepts gzip, or as it was. Every
 * answer that can be compressed says `Vary: Accept-Encoding`, so a cache keeps
 * both forms apart.
 * HEAD keeps the uncompressed headers.
 */
export async function compressResponse(
  request: Request,
  response: Response
): Promise<Response> {
  if (!compressible(response)) return response
  response.headers.append('Vary', 'Accept-Encoding')
  const declared = response.headers.get('content-length')
  if (
    request.method === 'HEAD' ||
    !response.body ||
    (declared !== null && !worthCompressing(Number(declared))) ||
    !acceptsEncoding(request.headers.get('accept-encoding'), 'gzip')
  )
    return response

  // Bun hands a Blob body over without copying it, so a long body goes
  // back out as it was.
  const body = await response.blob()
  const headers = new Headers(response.headers)
  if (!worthCompressing(body.size)) return withHeaders(response, headers, body)
  const gzipped = await gzipBytes(new Uint8Array(await body.arrayBuffer()))
  headers.set('Content-Encoding', 'gzip')
  headers.set('Content-Length', String(gzipped.byteLength))
  return withHeaders(response, headers, gzipped)
}
