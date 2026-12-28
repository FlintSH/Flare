import { requestPathname } from '@/lib/http/request'
import { PUBLIC_PATHS, isFileUrlPath } from '@/lib/middleware/constants'
import { CONSENT_PATH } from '@/lib/oauth/constants'
import { isSetupPath } from '@/lib/setup/navigation'

let authCheckerMod: typeof import('@/lib/middleware/auth-checker') | undefined
let authCheckerLoading:
  Promise<typeof import('@/lib/middleware/auth-checker')> | undefined

function loadAuthChecker() {
  if (authCheckerMod) return authCheckerMod
  if (!authCheckerLoading) {
    authCheckerLoading = import('@/lib/middleware/auth-checker').then(
      (mod) => {
        authCheckerMod = mod
        return mod
      },
      (error) => {
        authCheckerLoading = undefined
        throw error
      }
    )
  }
  return authCheckerLoading
}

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
  request: Request,
  pathname = requestPathname(request)
): Promise<Response | null> {
  if (
    !shouldRunPageMiddleware(pathname) ||
    pathname.startsWith('/u/') ||
    PUBLIC_PATHS.some((path) => pathname.startsWith(path)) ||
    isFileUrlPath(pathname) ||
    isSetupPath(pathname)
  )
    return null
  const mod = loadAuthChecker()
  const { checkAuthentication } = mod instanceof Promise ? await mod : mod
  return checkAuthentication(request)
}

/** Applies Flare's global and path-scoped security headers. */
export function applySecurityHeaders(
  pathname: string,
  response: Response
): Response {
  const { headers } = response
  for (let i = 0; i < GLOBAL_SECURITY_HEADERS.length; i++) {
    const [name, value] = GLOBAL_SECURITY_HEADERS[i]
    headers.set(name, value)
  }

  if (pathname === '/auth' || pathname.startsWith('/auth/')) {
    headers.set('Referrer-Policy', 'no-referrer')
    headers.set('Cache-Control', 'no-store')
  }

  // The consent screen is never shown inside another page, Flare's own
  // included: a frame could cover it and borrow the click that approves.
  if (pathname === CONSENT_PATH) {
    headers.set('X-Frame-Options', 'DENY')
    headers.set('Content-Security-Policy', "frame-ancestors 'none'")
  }

  if (
    pathname === '/api/oauth/authorize' ||
    pathname.startsWith('/api/oauth/authorize/')
  ) {
    headers.set('X-Frame-Options', 'DENY')
    headers.set('Referrer-Policy', 'no-referrer')
    headers.set('Cache-Control', 'no-store')
  }

  if (pathname.startsWith('/api/mcp/transfer/')) {
    headers.set('Referrer-Policy', 'no-referrer')
    headers.set('Cache-Control', 'no-store')
  }

  if (pathname.startsWith('/api/auth/email/')) {
    headers.set('Cache-Control', 'no-store')
  }

  return response
}
