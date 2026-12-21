import { CONSENT_PATH, REQUEST_COOKIE } from '@/lib/oauth/constants'

function readCookie(header: string | null, name: string): string | undefined {
  if (!header) return undefined
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq <= 0) continue
    if (part.slice(0, eq).trim() !== name) continue
    const raw = part.slice(eq + 1).trim()
    if (!raw) return undefined
    const unquoted =
      raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')
        ? raw.slice(1, -1)
        : raw
    return unquoted || undefined
  }
  return undefined
}

/**
 * Whether a request is a person's browser opening a page while a sign-in for
 * an agent waits in its cookie: the moment to send it on to finish that
 * sign-in. Only a page the person navigates to counts. Resuming uses the
 * cookie up, so a prefetch, a prerender or a data request that resumed would
 * spend it where nobody would see the consent screen.
 *
 * A data request is not a navigation to a document. A client that says nothing
 * about fetch metadata must at least be asking for HTML.
 */
export function resumesAgentSignIn(request: Request): boolean {
  if (
    request.method !== 'GET' ||
    !readCookie(request.headers.get('cookie'), REQUEST_COOKIE)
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
    header('rsc') !== null ||
    header('next-router-prefetch') !== null ||
    header('next-router-state-tree') !== null ||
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
