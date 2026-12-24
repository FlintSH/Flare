import type { MiddlewareHandler } from 'hono'

import { checkAuthentication } from '@/lib/middleware/auth-checker'
import { PUBLIC_PATHS, isFileUrlPath } from '@/lib/middleware/constants'
import { CONSENT_PATH } from '@/lib/oauth/constants'
import { withRequestContext } from '@/lib/runtime/request-scope'
import { isSetupPath } from '@/lib/setup/navigation'

import { responseSentCheck } from './connections'
import { renderNotFoundPage } from './html/not-found'
import { serveStaticAsset } from './static'

const GLOBAL_SECURITY_HEADERS: ReadonlyArray<readonly [string, string]> = [
  ['X-Content-Type-Options', 'nosniff'],
  ['X-Frame-Options', 'SAMEORIGIN'],
  ['Referrer-Policy', 'strict-origin-when-cross-origin'],
  ['Permissions-Policy', 'camera=(), microphone=(), geolocation=()'],
  ['Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload'],
  ['Cross-Origin-Opener-Policy', 'same-origin'],
]

/**
 * Whether page-level middleware (auth redirects) should run for `pathname`.
 *
 * `/api/*` handlers own their own session and bearer-token checks and must
 * return JSON 401/403 rather than HTML login redirects, while keeping full
 * request body streaming untouched.
 */
export function shouldRunPageMiddleware(pathname: string): boolean {
  if (pathname === '/api' || pathname.startsWith('/api/')) return false
  if (pathname === '/_flare' || pathname.startsWith('/_flare/')) return false
  return true
}

/**
 * The redirect for a signed-out visitor of an app page, or for one with a
 * waiting agent sign-in; null when the request may go on to its route.
 */
export async function evaluatePageMiddleware(
  request: Request
): Promise<Response | null> {
  const { pathname } = new URL(request.url)
  if (
    !shouldRunPageMiddleware(pathname) ||
    pathname.startsWith('/u/') ||
    PUBLIC_PATHS.some((path) => pathname.startsWith(path)) ||
    isFileUrlPath(pathname) ||
    isSetupPath(pathname)
  )
    return null
  return checkAuthentication(request)
}

/** Applies Flare's global and path-scoped security headers. */
export function applySecurityHeaders(
  pathname: string,
  response: Response
): Response {
  const headersToSet: Array<readonly [string, string]> = [
    ...GLOBAL_SECURITY_HEADERS,
  ]

  if (pathname === '/auth' || pathname.startsWith('/auth/')) {
    headersToSet.push(['Referrer-Policy', 'no-referrer'])
    headersToSet.push(['Cache-Control', 'no-store'])
  }

  // The consent screen is never shown inside another page, Flare's own
  // included: a frame could cover it and borrow the click that approves.
  if (pathname === CONSENT_PATH) {
    headersToSet.push(['X-Frame-Options', 'DENY'])
    headersToSet.push(['Content-Security-Policy', "frame-ancestors 'none'"])
  }

  if (
    pathname === '/api/oauth/authorize' ||
    pathname.startsWith('/api/oauth/authorize/')
  ) {
    headersToSet.push(['X-Frame-Options', 'DENY'])
    headersToSet.push(['Referrer-Policy', 'no-referrer'])
    headersToSet.push(['Cache-Control', 'no-store'])
  }

  if (pathname.startsWith('/api/mcp/transfer/')) {
    headersToSet.push(['Referrer-Policy', 'no-referrer'])
    headersToSet.push(['Cache-Control', 'no-store'])
  }

  if (pathname.startsWith('/api/auth/email/')) {
    headersToSet.push(['Cache-Control', 'no-store'])
  }

  for (const [name, value] of headersToSet) response.headers.set(name, value)
  return response
}

/**
 * Root Hono middleware: serves static assets, sends signed-out visitors of app
 * pages to sign in, runs everything else inside the request's context and
 * stamps security headers onto every response.
 */
export function createServerMiddleware(): MiddlewareHandler {
  return async (c, next) => {
    const rawRequest = c.req.raw
    const { pathname } = new URL(rawRequest.url)

    // Serve built Vite assets and public files before page middleware.
    if (rawRequest.method === 'GET' || rawRequest.method === 'HEAD') {
      const staticResponse = await serveStaticAsset(rawRequest, pathname)
      if (staticResponse) {
        c.res = applySecurityHeaders(pathname, staticResponse)
        return
      }
    }

    const redirect = await evaluatePageMiddleware(rawRequest)
    if (redirect) {
      c.res = applySecurityHeaders(pathname, redirect)
      return
    }

    // PostgreSQL can't store a null byte, so no name or ID has one. Looking
    // one up would fail instead of finding nothing.
    if (pathname.includes('%00')) {
      const missing = pathname.startsWith('/api/')
        ? Response.json(
            { error: 'Not found' },
            { status: 404, headers: { 'Cache-Control': 'private, no-store' } }
          )
        : await renderNotFoundPage()
      c.res = applySecurityHeaders(pathname, missing)
      return
    }

    // `c.env` is the Bun server, which knows the request it was handed.
    const responseSent = responseSentCheck(c.env, rawRequest)
    await withRequestContext(rawRequest, responseSent, next)

    if (c.res) {
      c.res = applySecurityHeaders(pathname, c.res)
    }
  }
}
