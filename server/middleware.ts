import { GET as embedGet } from '@/app/(raw)/[userUrlId]/[filename]/embed/route'
import type { MiddlewareHandler } from 'hono'

import { getToken } from '@/lib/auth/jwt'
import {
  RECOVERY_HEADER,
  RECOVERY_PATHS,
  recoveryRequestHeaders,
} from '@/lib/customization/recovery-request'
import { identifyCrawler } from '@/lib/embeds/crawlers'
import { checkAuthentication } from '@/lib/middleware/auth-checker'
import {
  PUBLIC_PATHS,
  isFileUrlPath,
  isSharePagePath,
} from '@/lib/middleware/constants'
import { CONSENT_PATH } from '@/lib/oauth/constants'
import { withRequestContext } from '@/lib/runtime/request-scope'
import { isSetupPath } from '@/lib/setup/navigation'

import { responseSentCheck } from './connections'
import { serveStaticAsset } from './static'

const GLOBAL_SECURITY_HEADERS: ReadonlyArray<readonly [string, string]> = [
  ['X-Content-Type-Options', 'nosniff'],
  ['X-Frame-Options', 'SAMEORIGIN'],
  ['Referrer-Policy', 'strict-origin-when-cross-origin'],
  ['Permissions-Policy', 'camera=(), microphone=(), geolocation=()'],
  ['Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload'],
  ['Cross-Origin-Opener-Policy', 'same-origin'],
]

const STATIC_PREFIXES = ['/assets/', '/fonts/', '/logos/'] as const
const STATIC_EXACT_PATHS = new Set([
  '/favicon.ico',
  '/icon.svg',
  '/video-poster.png',
])

const DEV_BYPASS_PREFIXES = [
  '/@vite/',
  '/@react-refresh',
  '/@fs/',
  '/@id/',
  '/node_modules/',
  '/client/',
  '/components/',
  '/hooks/',
  '/lib/',
  '/app/',
  '/types/',
] as const

/**
 * Whether page-level middleware (auth redirects, crawler `/embed` dispatch)
 * should run for `pathname`.
 *
 * `/api/*` handlers own their own session and bearer-token checks and must
 * return JSON 401/403 rather than HTML login redirects, while keeping full
 * request body streaming untouched.
 */
export function shouldRunPageMiddleware(pathname: string): boolean {
  if (pathname === '/api' || pathname.startsWith('/api/')) return false
  if (pathname === '/_flare' || pathname.startsWith('/_flare/')) return false
  if (STATIC_EXACT_PATHS.has(pathname)) return false
  if (STATIC_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
    return false
  }
  if (
    process.env.NODE_ENV === 'development' &&
    DEV_BYPASS_PREFIXES.some((prefix) => pathname.startsWith(prefix))
  ) {
    return false
  }
  return true
}

export interface CrawlerEmbedTarget {
  pathname: string
  search: string
  userUrlId: string
  filename: string
}

function safeDecodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

/**
 * Resolves the internal `/embed` rewrite target when a known link-preview
 * crawler requests a public file share page (`/{userUrlId}/{filename}`).
 */
export function resolveCrawlerEmbedRewrite(
  pathname: string,
  search: string,
  userAgent: string | null
): CrawlerEmbedTarget | null {
  if (!isSharePagePath(pathname)) return null
  if (!identifyCrawler(userAgent)) return null

  const segments = pathname.split('/')
  if (segments.length !== 3) return null
  const [, rawUserUrlId, rawFilename] = segments
  if (!rawUserUrlId || !rawFilename) return null

  return {
    pathname: `${pathname}/embed`,
    search,
    userUrlId: safeDecodeSegment(rawUserUrlId),
    filename: safeDecodeSegment(rawFilename),
  }
}

export type PageMiddlewareDecision =
  | { kind: 'next'; forwardedHeaders: Headers }
  | { kind: 'response'; response: Response; forwardedHeaders: Headers }
  | {
      kind: 'crawler-embed'
      target: CrawlerEmbedTarget
      forwardedHeaders: Headers
    }

/**
 * Evaluates Flare's page middleware policy (recovery headers, public paths,
 * crawler `/embed` dispatch, setup paths, and session check) for a Web
 * `Request`. Mirrors the previous `proxy.ts` behavior without Next.js.
 */
export async function evaluatePageMiddleware(
  request: Request
): Promise<PageMiddlewareDecision> {
  const url = new URL(request.url)
  const { pathname, search } = url

  const requestedRecovery =
    url.searchParams.get('recovery') === '1' &&
    RECOVERY_PATHS.includes(pathname)
  const recoveryToken = requestedRecovery
    ? await getToken({ req: request })
    : null
  const forwardedHeaders = recoveryRequestHeaders(
    request.headers,
    pathname,
    requestedRecovery,
    Boolean(recoveryToken)
  )

  if (!shouldRunPageMiddleware(pathname)) {
    return { kind: 'next', forwardedHeaders }
  }

  if (pathname.startsWith('/u/')) {
    return { kind: 'next', forwardedHeaders }
  }

  if (PUBLIC_PATHS.some((path) => pathname.startsWith(path))) {
    return { kind: 'next', forwardedHeaders }
  }

  if (isFileUrlPath(pathname)) {
    const crawlerTarget = resolveCrawlerEmbedRewrite(
      pathname,
      search,
      request.headers.get('user-agent')
    )
    if (crawlerTarget) {
      return { kind: 'crawler-embed', target: crawlerTarget, forwardedHeaders }
    }
    return { kind: 'next', forwardedHeaders }
  }

  if (isSetupPath(pathname)) {
    return { kind: 'next', forwardedHeaders }
  }

  const authResponse = await checkAuthentication(request)
  if (authResponse) {
    return { kind: 'response', response: authResponse, forwardedHeaders }
  }

  return { kind: 'next', forwardedHeaders }
}

function setHeaderSafe(
  response: Response,
  entries: ReadonlyArray<readonly [string, string]>
): Response {
  try {
    for (const [name, value] of entries) {
      response.headers.set(name, value)
    }
    return response
  } catch {
    const headers = new Headers(response.headers)
    for (const [name, value] of entries) {
      headers.set(name, value)
    }
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    })
  }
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

  return setHeaderSafe(response, headersToSet)
}

function requestWithHeaders(request: Request, headers: Headers): Request {
  const hadRecovery = request.headers.has(RECOVERY_HEADER)
  const hasRecovery = headers.has(RECOVERY_HEADER)
  if (
    !hadRecovery &&
    !hasRecovery &&
    request.headers.get(RECOVERY_HEADER) === headers.get(RECOVERY_HEADER)
  ) {
    return request
  }

  if (request.method === 'GET' || request.method === 'HEAD') {
    return new Request(request.url, {
      method: request.method,
      headers,
      signal: request.signal,
    })
  }

  const init: RequestInit & { duplex?: 'half' } = {
    method: request.method,
    headers,
    body: request.body,
    signal: request.signal,
    ...(request.body ? { duplex: 'half' } : {}),
  }
  return new Request(request.url, init)
}

/**
 * Root Hono middleware that establishes `RequestContext` ALS, strips/derives
 * recovery headers, serves static assets, applies page middleware (auth +
 * crawler `/embed` dispatch), and stamps security headers onto every response.
 */
export function createServerMiddleware(): MiddlewareHandler {
  return async (c, next) => {
    const rawRequest = c.req.raw
    const url = new URL(rawRequest.url)
    const { pathname } = url

    // Serve built Vite assets and public files before page middleware.
    if (rawRequest.method === 'GET' || rawRequest.method === 'HEAD') {
      const staticResponse = await serveStaticAsset(rawRequest, pathname)
      if (staticResponse) {
        c.res = applySecurityHeaders(pathname, staticResponse)
        return
      }
    }

    const decision = await evaluatePageMiddleware(rawRequest)
    const contextRequest = requestWithHeaders(
      rawRequest,
      decision.forwardedHeaders
    )

    // `c.env` is the Bun server, which knows the request it was handed.
    const responseSent = responseSentCheck(c.env, rawRequest)
    await withRequestContext(contextRequest, responseSent, async () => {
      if (decision.kind === 'response') {
        c.res = decision.response
        return
      }

      if (decision.kind === 'crawler-embed') {
        const targetUrl = new URL(
          `${decision.target.pathname}${decision.target.search}`,
          url.origin
        )
        const embedRequest = new Request(targetUrl, {
          method: rawRequest.method,
          headers: decision.forwardedHeaders,
          signal: rawRequest.signal,
        })
        c.res = await embedGet(embedRequest, {
          params: Promise.resolve({
            userUrlId: decision.target.userUrlId,
            filename: decision.target.filename,
          }),
        })
        return
      }

      await next()
    })

    if (c.res) {
      c.res = applySecurityHeaders(pathname, c.res)
    }
  }
}
