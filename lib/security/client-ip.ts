import { isIP } from 'node:net'

type HeaderSource = { get(name: string): string | null }

// Longest textual IPv6 address with brackets, a zone index, and a port.
const MAX_CANDIDATE = 100
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/

/**
 * An optional single header that the operator's edge sets or overwrites with
 * the client address, such as `CF-Connecting-IP`. When it is configured, no
 * other header is trusted.
 */
function configuredHeader(): string | null {
  const name = process.env.FLARE_CLIENT_IP_HEADER?.trim()
  return name && HEADER_NAME.test(name) ? name.toLowerCase() : null
}

/** One address from a header value, or null when it is not an address. */
export function parseClientAddress(value: string | null | undefined) {
  let candidate = value?.trim()
  if (!candidate || candidate.length > MAX_CANDIDATE) return null
  // `[2001:db8::1]` and `[2001:db8::1]:443` (RFC 7239, some load balancers).
  const bracketed = /^\[([^\]]+)\](?::\d{1,5})?$/.exec(candidate)
  if (bracketed) candidate = bracketed[1]
  // `203.0.113.9:51234`, as Azure Application Gateway and IIS ARR send it.
  else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d{1,5}$/.test(candidate))
    candidate = candidate.slice(0, candidate.lastIndexOf(':'))
  const version = isIP(candidate)
  if (!version) return null
  return version === 6 ? canonicalIPv6(candidate) : candidate
}

/**
 * One key per client, however the address was written: an IPv4-mapped
 * address (`::ffff:203.0.113.9`, `::ffff:cb00:7109`, or written out in full)
 * becomes the IPv4 address that dual-stack listeners report it as, and other
 * IPv6 addresses use the RFC 5952 text form. Zone indexes are dropped.
 */
function canonicalIPv6(address: string): string {
  // Bun's URL refuses a dotted ending after four groups and `::`.
  const groups = address
    .split('%', 1)[0]
    .replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (_, a, b, c, d) =>
      [a * 256 + +b, c * 256 + +d].map((group) => group.toString(16)).join(':')
    )
  const { hostname } = new URL(`http://[${groups}]`)
  const text = hostname.slice(1, -1)
  const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(text)
  if (!mapped) return text
  const [high, low] = mapped.slice(1).map((group) => parseInt(group, 16))
  return [high >> 8, high & 255, low >> 8, low & 255].join('.')
}

function firstEntry(value: string | null | undefined) {
  if (!value) return null
  const comma = value.indexOf(',')
  return comma === -1 ? value : value.slice(0, comma)
}

/**
 * The client address Flare uses for rate limits, login history, and request
 * keys, or null when the request carries none. Each caller decides what a
 * request without one counts as.
 *
 * By default this is `X-Real-IP`, then the first `X-Forwarded-For` entry,
 * skipping values that are not addresses. A trusted proxy must set or
 * replace these headers; anything it passes through is client input.
 * `FLARE_CLIENT_IP_HEADER` replaces both with one header for deployments
 * whose edge carries the address elsewhere, such as a CDN in front of the
 * proxy.
 */
export function clientIp(headers: HeaderSource): string | null {
  const configured = configuredHeader()
  if (configured) return parseClientAddress(firstEntry(headers.get(configured)))
  return (
    parseClientAddress(headers.get('x-real-ip')) ??
    parseClientAddress(firstEntry(headers.get('x-forwarded-for')))
  )
}

/**
 * The client a limit counts a request under: its address, or its `/64` network
 * for IPv6, where one client can use any address of its network.
 */
export function clientNetwork(headers: HeaderSource): string | null {
  const ip = clientIp(headers)
  if (!ip?.includes(':')) return ip
  const [head, tail = []] = ip
    .split('::')
    .map((part) => part.split(':').filter(Boolean))
  const zeros = Array<string>(8 - head.length - tail.length).fill('0')
  return `${[...head, ...zeros, ...tail].slice(0, 4).join(':')}::/64`
}

/** Reads a plain header record, as NextAuth passes to credential providers. */
export function headerRecord(
  record: Record<string, string | string[] | undefined> | undefined
): HeaderSource {
  return {
    get(name) {
      const value = record?.[name.toLowerCase()]
      return Array.isArray(value) ? (value[0] ?? null) : (value ?? null)
    },
  }
}
