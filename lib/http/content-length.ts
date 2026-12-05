import { ServerResponse } from 'node:http'

/**
 * Next.js 16.4.5 and later drop `Content-Length` from every route handler
 * response (GHSA-pc58-hwjq-p385), because a response forwarded from `fetch()`
 * can keep the length of a body that was decoded on the way in. Flare
 * forwards no fetched response: a length it declares is the size of bytes it
 * read from storage. Without it a download shows no progress, HEAD reports
 * no size and a range has no length (vercel/next.js#101854).
 *
 * `keepContentLength` copies a handler's length into this header, which
 * Next.js lets through, and `setHeader` below sends it as `Content-Length`.
 * `instrumentation.ts` loads this module at startup. Remove both once
 * Next.js sends a handler's own length again.
 */
export const DECLARED_LENGTH = 'x-flare-content-length'

const installed = Symbol.for('flare.http.declaredLength')
const prototype = ServerResponse.prototype as typeof ServerResponse.prototype &
  Record<symbol, unknown>

// Every server bundle evaluates this module; patch the shared prototype once.
if (!prototype[installed]) {
  const setHeader = prototype.setHeader
  prototype.setHeader = function (name, value) {
    // Next.js 16.4.5 passes a single value as an array.
    return typeof name === 'string' && name.toLowerCase() === DECLARED_LENGTH
      ? setHeader.call(this, 'Content-Length', String(value))
      : setHeader.call(this, name, value)
  }
  prototype[installed] = true
}

/** Carry the `Content-Length` a handler declared past Next.js to the client. */
export function keepContentLength(response: Response): Response {
  const length = response.headers.get('content-length')
  try {
    if (length !== null) response.headers.set(DECLARED_LENGTH, length)
  } catch {
    // A response with immutable headers is answered as it is.
  }
  return response
}
