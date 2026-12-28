import { setAuditActor } from '@/lib/audit'
import type { Permission, RoleSummary } from '@/lib/permissions/catalog'
import { getRequestContext, oncePerRequest } from '@/lib/runtime/request-scope'

import { type Account, findSignIn } from './account'
import { type AuthJWT, getToken } from './jwt'
import { noteSessionActivity } from './sessions'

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

const sessionAccounts = new WeakMap<Session, Account>()

/**
 * The live account loaded alongside `session` by `sessionFor`, when available.
 */
export function accountForSession(session: Session): Account | undefined {
  return sessionAccounts.get(session)
}

/**
 * Validates `signIn` against `token`, notes session activity, records the
 * audit actor, and builds the `Session` object.
 */
export async function sessionFromSignIn(
  token: AuthJWT,
  signIn: {
    account: Account
    browserSession: {
      id: string
      userId: string
      lastSeenAt: Date
      expiresAt: Date
    }
  }
): Promise<Session | null> {
  const { account, browserSession } = signIn
  if (
    token.sessionVersion !== account.sessionVersion ||
    (account.passkeyRequired &&
      !['passkey', 'passkey-recovery'].includes(token.authMethod || ''))
  )
    return null

  await noteSessionActivity(browserSession)
  setAuditActor({ id: account.id, name: account.name })
  const session: Session = {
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
  sessionAccounts.set(session, account)
  return session
}

/**
 * The session a sign-in cookie's token stands for, from the live account row
 * and browser session record, or null once it has ended. Records the audit actor.
 */
export async function sessionFor(token: AuthJWT): Promise<Session | null> {
  const signIn = await findSignIn(token)
  if (!signIn) return null
  return sessionFromSignIn(token, signIn)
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
  if (!req || !req.headers.get('cookie')) return null

  if (!request || request === activeContext?.request) {
    return oncePerRequest('auth:session', () => resolveSessionForRequest(req))
  }
  return resolveSessionForRequest(req)
}
