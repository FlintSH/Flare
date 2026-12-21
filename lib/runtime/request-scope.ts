import { AsyncLocalStorage } from 'node:async_hooks'

type Scope = Map<string, unknown>

export interface RequestContext {
  request: Request
  headers: Headers
  cookies: Map<string, string>
  /**
   * Whether the server has finished sending this request's response, or the
   * client has gone. Absent when the server can't tell.
   */
  responseSent?: () => boolean
}

// Bundles or hot-reloaded modules share the same process-wide ALS instances.
const scopeStoreKey = Symbol.for('flare.runtime.request-scope')
const contextStoreKey = Symbol.for('flare.runtime.request-context')

const processState = globalThis as typeof globalThis & {
  [scopeStoreKey]?: AsyncLocalStorage<Scope>
  [contextStoreKey]?: AsyncLocalStorage<RequestContext>
}

const handlerScope = (processState[scopeStoreKey] ??=
  new AsyncLocalStorage<Scope>())
const requestContextStore = (processState[contextStoreKey] ??=
  new AsyncLocalStorage<RequestContext>())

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
 * Runs a handler with both an active `RequestContext` (request, headers,
 * parsed cookies, and the server's `responseSent` check when it has one) and
 * a fresh per-request `oncePerRequest` scope.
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
    cookies: parseCookieHeader(request.headers.get('cookie')),
    responseSent,
  }
  return requestContextStore.run(context, () =>
    handlerScope.run(new Map(), run)
  )
}

/** Returns the active request context, if executing inside `withRequestContext`. */
export function getRequestContext(): RequestContext | undefined {
  return requestContextStore.getStore()
}

/** Returns the active request headers, if executing inside `withRequestContext`. */
export function getRequestHeaders(): Headers | undefined {
  return requestContextStore.getStore()?.headers
}

/** Returns a single decoded cookie from the active request, if present. */
export function getRequestCookie(name: string): string | undefined {
  return requestContextStore.getStore()?.cookies.get(name)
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
