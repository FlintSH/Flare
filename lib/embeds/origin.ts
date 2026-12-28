import { publicOrigin } from '@/lib/security/public-origin'

interface CachedOrigin {
  host: string
  hostWithDefaultPort: string | null
  base: string
}

let cachedEnvValue: string | undefined
let hasCachedOrigin = false
let cachedOrigin: CachedOrigin | null = null

function configuredOrigin(): CachedOrigin | null {
  const raw = process.env.NEXTAUTH_URL
  if (hasCachedOrigin && raw === cachedEnvValue) return cachedOrigin
  cachedEnvValue = raw
  hasCachedOrigin = true
  const configured = publicOrigin()
  if (!configured) {
    cachedOrigin = null
    return null
  }
  // URL strips the default port and normalizes host names to lowercase.
  const port = configured.protocol === 'https:' ? '443' : '80'
  cachedOrigin = {
    host: configured.host,
    hostWithDefaultPort: configured.port ? null : `${configured.host}:${port}`,
    base: configured.origin + configured.pathname.replace(/\/+$/, ''),
  }
  return cachedOrigin
}

/**
 * The address a request reached Flare at, without a trailing slash, for the
 * absolute URLs a preview needs. The configured public address wins when the
 * request names its host, so its scheme is right behind any proxy. Another
 * host, such as a second domain, is taken to use HTTPS in production: Flare
 * can't see which scheme a proxy accepted.
 */
export function requestOrigin(headers: Headers): string {
  const configured = configuredOrigin()
  const host = headers.get('host')
  if (configured) {
    if (!host) return configured.base
    const matches = (value: string | undefined) => {
      if (!value) return false
      const lower = value.toLowerCase()
      return (
        lower === configured.host ||
        (configured.hostWithDefaultPort !== null &&
          lower === configured.hostWithDefaultPort)
      )
    }
    if (matches(host)) return configured.base
    // A forwarded host is only ever recognized, never repeated: any client can
    // send one, and a preview must not name a host of the client's choosing.
    const forwarded = headers.get('x-forwarded-host')?.split(',')[0]?.trim()
    if (matches(forwarded)) return configured.base
  }
  const scheme = process.env.NODE_ENV === 'production' ? 'https' : 'http'
  return (
    URL.parse(`${scheme}://${host ?? 'localhost:3000'}`)?.origin ??
    'http://localhost:3000'
  )
}
