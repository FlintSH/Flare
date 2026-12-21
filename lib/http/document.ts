/**
 * `Cache-Control` for the HTML documents Flare renders on each request: share
 * pages and their password prompts, shared folders, app pages, 404 and error
 * pages. They depend on who asks (the owner's session, a password, the
 * Referer, a link-preview crawler) and on settings that change, so no browser
 * or shared cache may keep them. This is the value Next.js sent for them.
 */
export const DOCUMENT_CACHE_CONTROL =
  'private, no-cache, no-store, max-age=0, must-revalidate'

/**
 * An HTML document response with its byte length declared. `GET` frames the
 * body itself; the declared length is what a `HEAD` request reports, because
 * `HEAD` gets the headers of the `GET` response without its body.
 */
export function htmlResponse(
  html: string,
  init: { status?: number; headers?: HeadersInit } = {}
): Response {
  const headers = new Headers(init.headers)
  headers.set('Content-Type', 'text/html; charset=utf-8')
  if (!headers.has('Cache-Control'))
    headers.set('Cache-Control', DOCUMENT_CACHE_CONTROL)
  headers.set('Content-Length', String(Buffer.byteLength(html, 'utf8')))
  return new Response(html, { status: init.status ?? 200, headers })
}
