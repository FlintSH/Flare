import { setAuditActor } from '@/lib/audit'
import type { Permission, RoleSummary } from '@/lib/permissions/catalog'
import { getRequestContext, oncePerRequest } from '@/lib/runtime/request-scope'

import { sessionAccount } from './account'
import { type AuthJWT, getToken } from './jwt'
import { findBrowserSession, noteSessionActivity } from './sessions'

export interface SessionUser {
  id: string
  name: string
  email: string
  image: string | null
  roles: RoleSummary[]
  permissions: Permission[]
  emailAccessRequired?: boolean
  authTime?: number
  authMethod?: string
  sessionVersion?: number
  sessionId?: string
}

export interface Session {
  user: SessionUser
  expires: string
}

/**
 * The session a sign-in cookie's token stands for, from the live account row
 * and browser session record, or null once it has ended. Records the audit actor.
 */
export async function sessionFor(token: AuthJWT): Promise<Session | null> {
  // The account and the browser session are independent reads, so one
  // round trip answers both. Later checks of this request reuse the account.
  const [account, browserSession] = await Promise.all([
    sessionAccount(token.id),
    findBrowserSession(token.id, token.sessionId, token.sessionVersion),
  ])
  if (
    !account ||
    !browserSession ||
    token.sessionVersion !== account.sessionVersion ||
    (account.passkeyRequired &&
      !['passkey', 'passkey-recovery'].includes(token.authMethod || ''))
  )
    return null

  await noteSessionActivity(browserSession)
  setAuditActor({ id: account.id, name: account.name })
  return {
    expires: browserSession.expiresAt.toISOString(),
    user: {
      id: account.id,
      roles: account.access.roles,
      permissions: account.access.permissions,
      image: account.image || null,
      name: account.name || '',
      email: account.email || '',
      emailAccessRequired: account.emailAccessRequired,
      authTime: token.authTime,
      authMethod: token.authMethod,
      sessionVersion: account.sessionVersion,
      sessionId: browserSession.id,
    },
  }
}

async function resolveSessionForRequest(
  request: Request
): Promise<Session | null> {
  const token = await getToken(request)
  return token?.id ? sessionFor(token) : null
}

/**
 * Reads, decrypts, and validates the current browser session from `request`
 * (or the active `RequestContext` ALS). Memoized per request via
 * `oncePerRequest` when reading the active request.
 */
export async function getServerSession(
  request?: Request
): Promise<Session | null> {
  const activeContext = getRequestContext()
  const req = request ?? activeContext?.request
  if (!req) return null

  if (!request || request === activeContext?.request) {
    return oncePerRequest('auth:session', () => resolveSessionForRequest(req))
  }
  return resolveSessionForRequest(req)
}
