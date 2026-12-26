import type { FlareConfig } from '@/lib/config'

/** Compressed pages and their keys kept at most, in bytes: a few hundred. */
const MAX_BYTES = 4 * 1024 ** 2

type Page = { body: ArrayBuffer; headers: Headers; bytes: number }

/** Least recently used first. */
let pages = new Map<string, Page>()
let bytes = 0
let drawnWith: FlareConfig | undefined

/** The page kept under `key`, unless the settings changed since. */
export function reusedPage(config: FlareConfig, key: string): Response | null {
  // Saved settings are one shared object until they change.
  if (drawnWith !== config) {
    drawnWith = config
    pages = new Map()
    bytes = 0
  }
  const page = pages.get(key)
  if (!page) return null
  pages.delete(key)
  pages.set(key, page)
  return new Response(page.body, { headers: page.headers })
}

/** Keeps a finished page as it was sent, if it was compressed. */
export async function keepPage(
  config: FlareConfig,
  key: string,
  response: Response
): Promise<Response> {
  if (response.headers.get('content-encoding') !== 'gzip') return response
  const body = await response.arrayBuffer()
  const page = {
    body,
    headers: response.headers,
    bytes: body.byteLength + key.length * 2,
  }
  if (drawnWith === config) {
    bytes += page.bytes - (pages.get(key)?.bytes ?? 0)
    pages.delete(key)
    pages.set(key, page)
    for (const [oldest, { bytes: freed }] of pages) {
      if (bytes <= MAX_BYTES) break
      pages.delete(oldest)
      bytes -= freed
    }
  }
  return new Response(body, { headers: page.headers })
}
