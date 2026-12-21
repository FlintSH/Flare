import { isIP } from 'node:net'

type HeaderSource = { get(name: string): string | null }
type Env = Record<string, string | undefined>

const DEFAULT_PORT = 3000

// The server records its port here once it listens. Bundles share one copy.
const portKey = Symbol.for('flare.http.listen-port')
const processState = globalThis as typeof globalThis & {
  [portKey]?: number
}

/** `PORT`, or 3000 when it is unset or not a port number. */
export function listenPort(env: Env = process.env): number {
  const parsed = Number.parseInt(env.PORT ?? '', 10)
  return parsed > 0 && parsed <= 65535 ? parsed : DEFAULT_PORT
}

/**
 * The one address `FLARE_LISTEN_HOST` names, or null to listen on every IPv4
 * and IPv6 address, as `next start` did. The generic `HOSTNAME` is never
 * read: login shells and container runtimes set it to the machine's name.
 */
export function listenHost(env: Env = process.env): string | null {
  const value = env.FLARE_LISTEN_HOST?.trim()
  if (!value) return null
  // `[::1]`, as IPv6 addresses are written in URLs.
  return /^\[(.+)\]$/.exec(value)?.[1] ?? value
}

/** Records the port the server listens on, which the OS picks for port 0. */
export function recordListenPort(port: number) {
  processState[portKey] = port
}

function isLoopback(host: string) {
  return (
    host.toLowerCase() === 'localhost' ||
    host === '::1' ||
    (isIP(host) === 4 && host.startsWith('127.'))
  )
}

/**
 * The origin people have when they open Flare directly rather than through
 * its public address, such as `http://localhost:3000`. It is `localhost` and
 * the port Flare listens on, unless `FLARE_LISTEN_HOST` names one address
 * that isn't a loopback one. As with the Next.js server Flare ran on before,
 * `X-Forwarded-Proto: https` makes the scheme `https`, and neither `Host`
 * nor `X-Forwarded-Host` is ever read.
 */
export function listenOrigin(headers: HeaderSource): string | null {
  const host = listenHost()
  const name =
    !host || host === '0.0.0.0' || host === '::' || isLoopback(host)
      ? 'localhost'
      : isIP(host) === 6
        ? `[${host}]`
        : host
  const scheme = headers.get('x-forwarded-proto')?.includes('https')
    ? 'https'
    : 'http'
  const port = processState[portKey] ?? listenPort()
  try {
    return new URL(`${scheme}://${name}:${port}`).origin
  } catch {
    return null
  }
}
