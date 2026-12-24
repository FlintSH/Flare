import { setAuditActor } from '@/lib/audit'
import type { Permission, RoleSummary } from '@/lib/permissions/catalog'
import { getRequestContext, oncePerRequest } from '@/lib/runtime/request-scope'

import { sessionAccount } from './account'
import { type AuthJWT, getToken } from './jwt'
import { SecurityError } from './security/shared'
import { findBrowserSession, validateBrowserSession } from './sessions'

export interface SessionUser {
  id: string
  name: string
  email: string
  image: string | null
  roles: RoleSummary[]
  permissions: Permission[]
  urlId?: string
  vanityId?: string | null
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
 * Validates an existing session JWT against the live account row and browser
 * session record, refreshing account profile/standing fields and recording the
 * audit actor. Throws a 401 `SecurityError` when the session has been
 * invalidated; any other error leaves open whether it still counts.
 */
export async function validateExistingToken(token: AuthJWT): Promise<AuthJWT> {
  // The account and the browser session are independent reads, so one
  // round trip answers both. Later checks of this request reuse the account.
  const [freshUser, browserSession] = await Promise.all([
    sessionAccount(token.id),
    findBrowserSession(token.id, token.sessionId, token.sessionVersion),
  ])

  if (!freshUser) {
    throw new SecurityError('Session invalidated: User not found', 401)
  }

  if (token.sessionVersion !== freshUser.sessionVersion) {
    throw new SecurityError('Session invalidated: Version mismatch', 401)
  }

  if (
    freshUser.passkeyRequired &&
    !['passkey', 'passkey-recovery'].includes(token.authMethod || '')
  ) {
    throw new SecurityError(
      'Session invalidated: Passkey sign-in required',
      401
    )
  }

  const activeSession = await validateBrowserSession(
    token.id,
    token.sessionId,
    token.sessionVersion,
    browserSession
  )
  token.sessionExpiresAt = activeSession.expiresAt.toISOString()
  setAuditActor({ id: freshUser.id, name: freshUser.name })

  // Remove obsolete authority from cookies issued before the role migration.
  delete token.role
  token.image = freshUser.image
  token.name = freshUser.name
  token.email = freshUser.email
  token.sessionVersion = freshUser.sessionVersion
  token.emailAccessRequired = freshUser.emailAccessRequired

  return token
}

/** Whether `validateExistingToken` found the session over, rather than failing to check it. */
export function sessionEnded(error: unknown) {
  return error instanceof SecurityError && error.status === 401
}

/** Projects a validated JWT and its live account roles/permissions into a `Session`. */
export async function buildSessionFromToken(token: AuthJWT): Promise<Session> {
  const access = (await sessionAccount(token.id))?.access
  return {
    expires: token.sessionExpiresAt || '',
    user: {
      id: token.id,
      roles: access?.roles ?? [],
      permissions: access?.permissions ?? [],
      image: token.image || null,
      name: token.name || '',
      email: token.email || '',
      emailAccessRequired: token.emailAccessRequired,
      authTime: token.authTime,
      authMethod: token.authMethod,
      sessionVersion: token.sessionVersion,
      sessionId: token.sessionId,
    },
  }
}

async function resolveSessionForRequest(
  request: Request
): Promise<Session | null> {
  const token = await getToken({ req: request })
  if (!token?.id) return null
  try {
    const refreshed = await validateExistingToken({ ...token })
    return await buildSessionFromToken(refreshed)
  } catch (error) {
    if (sessionEnded(error)) return null
    throw error
  }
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

/** Alias for reading the active request's browser session once per request. */
export async function getRequestSession(
  request?: Request
): Promise<Session | null> {
  return getServerSession(request)
}
