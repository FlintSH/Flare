import { normalizePathname } from '@/lib/router/address'

import { getRequestUrl, hasQuery, requestPathname } from './request'

/**
 * The path Flare serves for `pathname`: repeated slashes collapsed into one
 * and a trailing slash removed. `null` when `pathname` already is that path.
 * The result never starts with `//`, so it can't name another host.
 */
export function canonicalPath(pathname: string): string | null {
  if (
    !pathname.includes('//') &&
    (pathname.length <= 1 || pathname.charCodeAt(pathname.length - 1) !== 47)
  ) {
    return null
  }
  const canonical = normalizePathname(pathname.replace(/\/{2,}/g, '/'))
  return canonical === pathname ? null : canonical
}

/**
 * A `308` to the canonical path, keeping the query string, for a request
 * whose path has a trailing or doubled slash. A `308` keeps the method and
 * body, so an API client that adds a slash still reaches its route. The
 * `Location` is a path on this origin.
 */
export function canonicalPathRedirect(
  request: Request,
  pathname = requestPathname(request)
): Response | null {
  const path = canonicalPath(pathname)
  if (path === null) return null
  const search = hasQuery(request) ? getRequestUrl(request).search : ''
  const location = path + search
  return new Response(location, {
    status: 308,
    headers: {
      Location: location,
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Length': String(Buffer.byteLength(location, 'utf8')),
    },
  })
}
