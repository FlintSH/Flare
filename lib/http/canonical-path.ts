/**
 * The path Flare serves for `pathname`: repeated slashes collapsed into one
 * and a trailing slash removed. `null` when `pathname` already is that path.
 * The result never starts with `//`, so it can't name another host.
 */
export function canonicalPath(pathname: string): string | null {
  const collapsed = pathname.replace(/\/{2,}/g, '/')
  const trimmed =
    collapsed.length > 1 && collapsed.endsWith('/')
      ? collapsed.slice(0, -1)
      : collapsed
  return trimmed === pathname ? null : trimmed
}

/**
 * A `308` to the canonical path, keeping the query string, for a request
 * whose path has a trailing or doubled slash. A `308` keeps the method and
 * body, so an API client that adds a slash still reaches its route. The
 * `Location` is a path on this origin, as Next.js sent it.
 */
export function canonicalPathRedirect(request: Request): Response | null {
  const url = new URL(request.url)
  const path = canonicalPath(url.pathname)
  if (path === null) return null
  const location = path + url.search
  return new Response(location, {
    status: 308,
    headers: {
      Location: location,
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Length': String(Buffer.byteLength(location, 'utf8')),
    },
  })
}
