/**
 * How Flare's Bun server listens and treats the connection under each
 * request: the client's address, and time limits that keep those of Node's
 * HTTP server, which Flare ran on before. Bun's own single idle timeout
 * would close a connection while Flare is still working on its answer.
 */
import { listenHost } from '@/lib/http/listen-address'

/** How long a connection may go without data moving, by phase. */
export interface ConnectionLimits {
  /**
   * Seconds without data moving after which the connection closes while
   * Flare sends an answer, while a kept-alive connection waits for its next
   * request, and for a body still arriving after `bodySeconds`. Bun's
   * `idleTimeout`; at most 255.
   */
  idleSeconds: number
  /**
   * Seconds a request body may take to arrive with pauses of any length, as
   * Node's `requestTimeout` allowed.
   */
  bodySeconds: number
}

export const CONNECTION_LIMITS: ConnectionLimits = {
  idleSeconds: 120,
  bodySeconds: 300,
}

/**
 * Starts a server on the address FLARE_LISTEN_HOST names or, as `next start`
 * did, on every IPv4 and IPv6 address: `::`, or `0.0.0.0` where the system
 * has no IPv6. HOSTNAME, which shells and container runtimes set to the
 * machine's name, plays no part.
 */
export function listen<T>(start: (hostname: string) => T): T {
  const host = listenHost()
  if (host) return start(host)
  try {
    return start('::')
  } catch (error) {
    // A port in use stays an error, rather than leaving Flare on IPv4 alone
    // beside whatever holds the port on IPv6.
    if ((error as { code?: unknown } | null)?.code === 'EADDRINUSE') throw error
    return start('0.0.0.0')
  }
}

/** What the handler uses of the Bun server a request arrived on. */
export interface ConnectionControl {
  requestIP(request: Request): { address: string } | null
  timeout(request: Request, seconds: number): void
}

/**
 * Whether the server has sent its response to `request`, or the client has
 * gone: Bun's `requestIP` answers null from then on, even while the
 * connection stays open for the next request. Undefined for a server
 * without it.
 */
export function responseSentCheck(
  server: unknown,
  request: Request
): (() => boolean) | undefined {
  const control = server as Partial<ConnectionControl> | undefined
  if (typeof control?.requestIP !== 'function') return undefined
  return () => control.requestIP!(request) === null
}

/**
 * Gives a request without `X-Forwarded-For` the address of the socket it
 * came from, as Next.js did, so rate limits, sessions and login history count
 * each client that connects directly as itself. A header the request carries
 * wins: a proxy's, or one a client that reaches the port directly sends.
 */
export function addSocketAddress(
  headers: Headers,
  address: string | null | undefined
) {
  if (address && !headers.has('x-forwarded-for'))
    headers.set('x-forwarded-for', address)
}

function hasBody(request: Request) {
  const length = request.headers.get('content-length')
  return (
    request.headers.has('transfer-encoding') ||
    (length !== null && Number(length) > 0)
  )
}

const BODY_READERS = [
  'arrayBuffer',
  'blob',
  'bytes',
  'formData',
  'json',
  'text',
] as const
const bodyGetter = Object.getOwnPropertyDescriptor(Request.prototype, 'body')
  ?.get as ((this: Request) => ReadableStream<Uint8Array> | null) | undefined

/** `source`, calling `ended` once it is read to the end, fails or is cancelled. */
function observeEnd(
  source: ReadableStream<Uint8Array>,
  ended: () => void
): ReadableStream<Uint8Array> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        reader ??= source.getReader()
        try {
          const chunk = await reader.read()
          if (chunk.done) {
            ended()
            controller.close()
          } else controller.enqueue(chunk.value)
        } catch (error) {
          ended()
          controller.error(error)
        }
      },
      cancel(reason) {
        ended()
        return reader ? reader.cancel(reason) : source.cancel(reason)
      },
    },
    { highWaterMark: 0 }
  )
}

/**
 * Calls `received` once the app has read the request's body, whichever way
 * it reads it: a method such as `json()` or the `body` stream. A read that
 * fails counts too; the connection is gone or the body is.
 */
function onBodyRead(request: Request, received: () => void) {
  let called = false
  const done = () => {
    if (called) return
    called = true
    received()
  }
  for (const name of BODY_READERS) {
    const read = request[name] as (...args: unknown[]) => Promise<unknown>
    Object.defineProperty(request, name, {
      configurable: true,
      writable: true,
      value: (...args: unknown[]) =>
        Reflect.apply(read, request, args).finally(done),
    })
  }
  if (!bodyGetter) return
  let body: ReadableStream<Uint8Array> | null | undefined
  Object.defineProperty(request, 'body', {
    configurable: true,
    get() {
      if (body === undefined) {
        const source = bodyGetter.call(request)
        body = source && observeEnd(source, done)
      }
      return body
    },
  })
}

/**
 * Wraps the app for `Bun.serve`. Once a request's headers are in:
 *
 * - Its body may pause for as long as it likes for `bodySeconds`. A body
 *   still arriving after that keeps the connection while data moves.
 * - Nothing limits how long Flare works on the answer.
 * - Sending the answer and waiting for the next request on the connection
 *   close it after `idleSeconds` without data moving.
 */
export function createRequestHandler(
  handle: (
    request: Request,
    server: ConnectionControl
  ) => Response | Promise<Response>,
  limits: ConnectionLimits = CONNECTION_LIMITS
): (request: Request, server: ConnectionControl) => Promise<Response> {
  return async (request, server) => {
    addSocketAddress(request.headers, server.requestIP(request)?.address)
    server.timeout(request, 0)
    let answered = false
    let late: ReturnType<typeof setTimeout> | undefined
    if (hasBody(request)) {
      late = setTimeout(
        () => server.timeout(request, limits.idleSeconds),
        limits.bodySeconds * 1000
      )
      onBodyRead(request, () => {
        clearTimeout(late)
        if (!answered) server.timeout(request, 0)
      })
    }
    try {
      return await handle(request, server)
    } finally {
      answered = true
      clearTimeout(late)
      server.timeout(request, limits.idleSeconds)
    }
  }
}
