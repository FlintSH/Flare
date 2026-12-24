import { CONSENT_PATH, REQUEST_COOKIE } from '@/lib/oauth/constants'
import { parseCookieHeader } from '@/lib/runtime/request-scope'

/**
 * Whether a request is a person's browser opening a page while a sign-in for
 * an agent waits in its cookie. Resuming uses the cookie up, so a prefetch, a
 * prerender or a data request must not count: it would spend the cookie where
 * nobody sees the consent screen. A client without fetch metadata must at
 * least ask for HTML.
 */
export function resumesAgentSignIn(request: Request): boolean {
  if (
    request.method !== 'GET' ||
    !parseCookieHeader(request.headers.get('cookie')).get(REQUEST_COOKIE)
  )
    return false
  const { pathname } = new URL(request.url)
  // The login and confirmation pages are where the person is still working,
  // and the consent screen is where a resumed sign-in ends up.
  if (
    pathname.startsWith('/auth/') ||
    pathname.startsWith('/api/') ||
    pathname.startsWith('/_flare/')
  )
    return false
  const header = (name: string) =>
    request.headers.get(name)?.toLowerCase() ?? null
  if (
    [header('purpose'), header('sec-purpose'), header('x-moz')].some(
      (value) => value?.includes('prefetch') || value?.includes('prerender')
    )
  )
    return false
  const destination = header('sec-fetch-dest')
  if (destination === null)
    return header('accept')?.includes('text/html') ?? false
  const mode = header('sec-fetch-mode')
  return destination === 'document' && (mode === null || mode === 'navigate')
}

/**
 * The consent screen is never shown inside another page, Flare's own
 * included: a frame could cover it and borrow the click that approves.
 */
export function refusesFraming(pathname: string): boolean {
  return pathname === CONSENT_PATH
}

export const FRAMING_HEADERS = {
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "frame-ancestors 'none'",
} as const
