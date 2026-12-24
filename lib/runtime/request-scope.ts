import { AsyncLocalStorage } from 'node:async_hooks'

type Scope = Map<string, unknown>

export interface RequestContext {
  request: Request
  headers: Headers
  /**
   * Whether the server has finished sending this request's response, or the
   * client has gone. Absent when the server can't tell.
   */
  responseSent?: () => boolean
}

const handlerScope = new AsyncLocalStorage<Scope>()
const requestContextStore = new AsyncLocalStorage<RequestContext>()

/**
 * Parses an HTTP `Cookie` request header into a map of name -> decoded value.
 * Preserves first-occurrence precedence per RFC 6265 and never throws on
 * malformed percent-encoding.
 */
export function parseCookieHeader(header: string | null): Map<string, string> {
  const cookies = new Map<string, string>()
  if (!header) return cookies

  for (const part of header.split(';')) {
    const eqIndex = part.indexOf('=')
    if (eqIndex <= 0) continue

    const name = part.slice(0, eqIndex).trim()
    if (!name || cookies.has(name)) continue

    let rawValue = part.slice(eqIndex + 1).trim()
    if (
      rawValue.length >= 2 &&
      rawValue.startsWith('"') &&
      rawValue.endsWith('"')
    ) {
      rawValue = rawValue.slice(1, -1)
    }

    let value = rawValue
    if (rawValue.includes('%')) {
      try {
        value = decodeURIComponent(rawValue)
      } catch {
        value = rawValue
      }
    }

    cookies.set(name, value)
  }

  return cookies
}

/**
 * Runs a handler with both an active `RequestContext` and a
 * fresh per-request `oncePerRequest` scope.
 */
export function withRequestContext<T>(request: Request, run: () => T): T
export function withRequestContext<T>(
  request: Request,
  responseSent: (() => boolean) | undefined,
  run: () => T
): T
export function withRequestContext<T>(
  request: Request,
  ...args: [() => T] | [(() => boolean) | undefined, () => T]
): T {
  const [responseSent, run] = args.length === 1 ? [undefined, ...args] : args
  const context: RequestContext = {
    request,
    headers: request.headers,
    responseSent,
  }
  return requestContextStore.run(context, () =>
    handlerScope.run(new Map(), run)
  )
}

export function getRequestContext(): RequestContext | undefined {
  return requestContextStore.getStore()
}

export function getRequestHeaders(): Headers | undefined {
  return requestContextStore.getStore()?.headers
}

/**
 * Runs a route handler as one per-request memoization scope without disturbing
 * an enclosing `RequestContext`.
 */
export function withRequestScope<T>(run: () => T): T {
  return handlerScope.run(new Map(), run)
}

/**
 * `load()`'s result, shared by every caller that asks under `name` while the
 * same request is handled, so a request reads it once. Nothing outlives the
 * request, and outside one each call loads again.
 */
export function oncePerRequest<T>(name: string, load: () => T): T {
  const scope = handlerScope.getStore()
  if (!scope) return load()
  if (!scope.has(name)) scope.set(name, load())
  return scope.get(name) as T
}
