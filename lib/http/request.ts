import { ZodError, type z } from 'zod'

import { isSameOriginRequest } from '@/lib/security/request-origin'

import { HttpError, InvalidInput } from './errors'

const requestUrlCache = new WeakMap<Request, URL>()

/** The parsed URL of `request`, cached on the request instance. */
export function getRequestUrl(request: Request): URL {
  let url = requestUrlCache.get(request)
  if (!url) {
    url = new URL(request.url)
    requestUrlCache.set(request, url)
  }
  return url
}

/**
 * The pathname of `request.url` without allocating a `URL` object for
 * already-normalized HTTP URLs; falls back to `getRequestUrl` on edge cases.
 */
export function requestPathname(request: Request): string {
  const url = request.url
  const schemeEnd = url.indexOf('://')
  if (schemeEnd === -1) return getRequestUrl(request).pathname
  let start = -1
  let end = url.length
  for (let i = schemeEnd + 3; i < url.length; i++) {
    const code = url.charCodeAt(i)
    if (code === 47) {
      start = i
      break
    }
    if (code === 63 || code === 35) return '/'
    if (code === 92) return getRequestUrl(request).pathname
  }
  if (start === -1) return '/'
  for (let i = start + 1; i < url.length; i++) {
    const code = url.charCodeAt(i)
    if (code === 63 || code === 35) {
      end = i
      break
    }
    if (code === 92 || code <= 32 || code > 126) {
      return getRequestUrl(request).pathname
    }
    if (code === 46 && url.charCodeAt(i - 1) === 47) {
      const next = url.charCodeAt(i + 1)
      if (
        i + 1 === url.length ||
        next === 47 ||
        next === 63 ||
        next === 35 ||
        (next === 46 &&
          (i + 2 === url.length ||
            url.charCodeAt(i + 2) === 47 ||
            url.charCodeAt(i + 2) === 63 ||
            url.charCodeAt(i + 2) === 35))
      ) {
        return getRequestUrl(request).pathname
      }
    }
  }
  return url.slice(start, end)
}

/** Whether `request.url` has a non-empty query string. */
export function hasQuery(request: Request): boolean {
  const url = request.url
  const q = url.indexOf('?')
  if (q === -1) return false
  const hash = url.indexOf('#')
  if (hash !== -1 && hash < q) return false
  const end = hash === -1 ? url.length : hash
  return end > q + 1
}

/** Whether the path portion of `url` contains a percent-encoded null byte. */
export function hasNullByteInPath(url: string): boolean {
  const idx = url.indexOf('%00')
  if (idx === -1) return false
  const q = url.indexOf('?')
  return q === -1 || idx < q
}

export function mediaType(message: { headers: Headers }) {
  const header = message.headers.get('content-type')
  if (!header) return ''
  const semi = header.indexOf(';')
  return (semi === -1 ? header : header.slice(0, semi)).trim().toLowerCase()
}

function assertMediaType(request: Request, type: string) {
  if (mediaType(request) !== type) throw new HttpError(415, `Use ${type}.`)
}

export function isWrite(request: Request) {
  return !['GET', 'HEAD', 'OPTIONS'].includes(request.method)
}

/** The request comes from Flare's own pages, whatever its method. */
export function assertSameOrigin(request: Request) {
  if (!isSameOriginRequest(request))
    throw new HttpError(403, 'Cross-origin requests are not allowed.')
}

const browserWrites = new WeakSet<Request>()

/**
 * A browser attaches the session cookie to requests other sites send, so a
 * write the cookie authenticates must come from Flare's own pages. Its body
 * readers then take only their own type, JSON or a multipart form, so the
 * plain-text and URL-encoded posts another site can send without a CORS
 * preflight are refused too.
 */
export function assertBrowserWrite(request: Request) {
  if (!isWrite(request)) return
  assertSameOrigin(request)
  browserWrites.add(request)
}

/** The body as bytes, refusing to buffer more than `limit` bytes. */
export async function readBody(
  request: Request,
  limit: number,
  {
    signal,
    tooLarge = 'Request body is too large.',
  }: { signal?: AbortSignal; tooLarge?: string } = {}
): Promise<Buffer> {
  if (Number(request.headers.get('content-length')) > limit)
    throw new HttpError(413, tooLarge)
  const reader = request.body?.getReader()
  if (!reader) return Buffer.alloc(0)
  const abort = () => void reader.cancel().catch(() => {})
  signal?.addEventListener('abort', abort, { once: true })
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      signal?.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        void reader.cancel().catch(() => {})
        throw new HttpError(413, tooLarge)
      }
      chunks.push(value)
    }
    signal?.throwIfAborted()
    if (chunks.length === 0) return Buffer.alloc(0)
    if (chunks.length === 1) {
      const chunk = chunks[0]
      return Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    }
    return Buffer.concat(chunks)
  } finally {
    signal?.removeEventListener('abort', abort)
    reader.releaseLock()
  }
}

/** Request input as `schema` reads it, or a 400 the route family words. */
export function parseInput<Schema extends z.ZodType>(
  schema: Schema,
  value: unknown
): z.output<Schema> {
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new InvalidInput(parsed.error)
  return parsed.data
}

/** JSON bodies are capped at 1 MiB unless a route sets a smaller limit. */
export const JSON_BODY_LIMIT = 1024 * 1024

type BodyOptions = { limit?: number; signal?: AbortSignal }

/** The JSON body as `schema` reads it; without one, whatever it holds. */
export async function readJson<Schema extends z.ZodType>(
  request: Request,
  schema: Schema,
  options?: BodyOptions
): Promise<z.output<Schema>>
export async function readJson(
  request: Request,
  options?: BodyOptions
): Promise<unknown>
export async function readJson(
  request: Request,
  schemaOrOptions?: z.ZodType | BodyOptions,
  options: BodyOptions = {}
): Promise<unknown> {
  const schema =
    schemaOrOptions && 'safeParse' in schemaOrOptions
      ? schemaOrOptions
      : undefined
  const { limit = JSON_BODY_LIMIT, signal } = schema
    ? options
    : ((schemaOrOptions as BodyOptions | undefined) ?? {})
  // A page of another site can post JSON as plain text without a CORS
  // preflight, unless it sets an Authorization header.
  if (
    browserWrites.has(request) ||
    (!isSameOriginRequest(request) && !request.headers.has('authorization'))
  )
    assertMediaType(request, 'application/json')
  const text = (await readBody(request, limit, { signal })).toString('utf8')
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new HttpError(400, 'Invalid JSON.')
  }
  return schema ? parseInput(schema, value) : value
}

/** Room for the boundaries and part headers around one file in a multipart body. */
export const FORM_FRAMING_BYTES = 64 * 1024

/**
 * The form in the body, refusing to buffer more than `limit` bytes. A body
 * that isn't the form its content type names is invalid input.
 */
export async function readForm(
  request: Request,
  { limit }: { limit: number }
): Promise<FormData> {
  if (browserWrites.has(request))
    assertMediaType(request, 'multipart/form-data')
  const body = await readBody(request, limit)
  try {
    return await new Response(new Uint8Array(body), {
      headers: { 'Content-Type': request.headers.get('content-type') ?? '' },
    }).formData()
  } catch {
    const message = 'Invalid form data.'
    throw new InvalidInput(
      new ZodError([{ code: 'custom', message, path: [], input: undefined }])
    )
  }
}
