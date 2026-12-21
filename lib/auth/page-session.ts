import { type Session, getRequestSession } from './server'

export { getRequestSession }
export type { Session }

/**
 * The browser session for a page render. Redirect handling (including pending
 * email verification) is owned by the Hono route layer.
 */
export async function getPageSession(
  request?: Request
): Promise<Session | null> {
  return getRequestSession(request)
}
