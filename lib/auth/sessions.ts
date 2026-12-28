import type { BrowserSession, Prisma } from '@prisma/client'

import { recordAudit } from '@/lib/audit'
import { viaDirectPool } from '@/lib/database/pg'
import { prisma } from '@/lib/database/prisma'
import { clientIp } from '@/lib/security/client-ip'
import { findAccountByEmail, findSignInAccount } from '@/lib/users/email-claim'

import { BROWSER_SESSION_DAYS, LOGIN_HISTORY_DAYS } from './security/policy'
import { revokeSecuritySessions } from './security/service'
import { SecurityError, lockSecurityUser } from './security/shared'
import type { Session } from './server'

export const BROWSER_SESSION_SECONDS = BROWSER_SESSION_DAYS * 24 * 60 * 60
export type LoginMetadata = {
  ipAddress: string | null
  userAgent: string | null
}

export function loginMetadata(headers: {
  get(name: string): string | null
}): LoginMetadata {
  return {
    ipAddress: clientIp(headers),
    userAgent:
      headers
        .get('user-agent')
        ?.replace(/[\u0000-\u001f\u007f]/g, '')
        .slice(0, 256) || null,
  }
}

/** A version snapshot from successful authentication fences concurrent revoke-all. */
export async function createBrowserSession(
  userId: string,
  sessionVersion: number,
  authMethod: string,
  metadata: LoginMetadata
) {
  const result = await prisma.$transaction(async (tx) => {
    const user = await lockSecurityUser(tx, userId)
    if (user.sessionVersion !== sessionVersion)
      throw new SecurityError('Session invalidated: Version mismatch', 401)
    const session = await tx.browserSession.create({
      data: {
        userId,
        sessionVersion,
        authMethod,
        ...metadata,
        expiresAt: new Date(Date.now() + BROWSER_SESSION_SECONDS * 1000),
      },
    })
    await tx.loginAttempt.create({
      data: { userId, authMethod, outcome: 'success', ...metadata },
    })
    return { session, name: user.name }
  })
  await recordAudit({
    action: 'auth.login',
    category: 'authentication',
    actorId: userId,
    actorName: result.name || userId,
    targetType: 'session',
    targetId: result.session.id,
    details: { authMethod, ...metadata },
  })
  return result.session
}

/** The record of a browser session that is still signed in, or null. */
export async function findBrowserSession(
  userId: string,
  id: string | undefined,
  sessionVersion: number
) {
  if (!id) return null
  return prisma.browserSession.findFirst({
    where: {
      id,
      userId,
      sessionVersion,
      revokedAt: null,
      expiresAt: { gt: new Date() },
    },
  })
}

/** Notes a live session's activity, at most once a minute. */
export async function noteSessionActivity(
  session: Pick<BrowserSession, 'id' | 'userId' | 'lastSeenAt'>
) {
  const now = Date.now()
  if (now - session.lastSeenAt.getTime() < 60_000) return
  const nowDate = new Date(now)
  const cutoffDate = new Date(now - 60_000)
  // Updating activity must never resurrect a concurrently revoked record. A
  // row somebody else has locked is left to the next request: waiting for it
  // would hold up the writes of every other account.
  await viaDirectPool(
    async (query) => {
      await query(
        `UPDATE "BrowserSession"
         SET "lastSeenAt" = $1::text::timestamptz AT TIME ZONE 'UTC'
         WHERE "id" = (
           SELECT "id" FROM "BrowserSession"
           WHERE "id" = $2 AND "userId" = $3 AND "revokedAt" IS NULL
             AND "lastSeenAt" < $4::text::timestamptz AT TIME ZONE 'UTC'
           FOR NO KEY UPDATE SKIP LOCKED
         )`,
        [
          nowDate.toISOString(),
          session.id,
          session.userId,
          cutoffDate.toISOString(),
        ],
        'write'
      )
    },
    async () => {
      await prisma.browserSession.updateMany({
        where: {
          id: session.id,
          userId: session.userId,
          revokedAt: null,
          lastSeenAt: { lt: cutoffDate },
        },
        data: { lastSeenAt: nowDate },
      })
    }
  )
}

/** Failed credentials are never retained. Unknown accounts remain anonymous. */
export async function recordFailedLogin(
  authMethod: string,
  metadata: LoginMetadata,
  identity: { email?: string; passkeyId?: string; userId?: string } = {}
) {
  let user: { id: string; name: string | null } | null = null
  if (identity.userId)
    user = await prisma.user.findUnique({
      where: { id: identity.userId },
      select: { id: true, name: true },
    })
  else if (identity.email && identity.email.length <= 320) {
    if (authMethod === 'passkey-recovery')
      user = await findAccountByEmail(prisma, identity.email, {
        id: true,
        name: true,
      })
    else
      user = await findSignInAccount(prisma, identity.email, {
        id: true,
        name: true,
      })
  } else if (identity.passkeyId)
    user =
      (
        await prisma.passkey.findUnique({
          where: { id: identity.passkeyId },
          select: { user: { select: { id: true, name: true } } },
        })
      )?.user || null
  if (user)
    await prisma.loginAttempt.create({
      data: { userId: user.id, authMethod, outcome: 'failure', ...metadata },
    })
  await recordAudit({
    action: 'auth.login',
    category: 'authentication',
    outcome: 'failure',
    actorId: null,
    targetType: 'user',
    targetId: user?.id,
    targetName: user?.name || undefined,
    details: { authMethod, ...metadata },
  })
}

async function lockSessionOwner(
  tx: Prisma.TransactionClient,
  session: Session
) {
  const user = await lockSecurityUser(tx, session.user.id)
  if (
    user.sessionVersion !== session.user.sessionVersion ||
    !session.user.sessionId
  )
    throw new SecurityError('Sign in again to continue.', 401)
  const current = await tx.browserSession.findFirst({
    where: {
      id: session.user.sessionId,
      userId: user.id,
      sessionVersion: user.sessionVersion,
      revokedAt: null,
      expiresAt: { gt: new Date() },
    },
  })
  if (!current) throw new SecurityError('Sign in again to continue.', 401)
  return { user, current }
}

/**
 * Signs the account out of the browser session `target.id`, of every browser
 * but the caller's, or of all of them. Only the last moves the account's
 * session version, so after the others the caller keeps working and connected
 * agents stay connected.
 */
export async function revokeBrowserSessions(
  session: Session,
  target: { id: string } | 'others' | 'all'
) {
  const id = typeof target === 'string' ? undefined : target.id
  const result = await prisma.$transaction(async (tx) => {
    const { user, current } = await lockSessionOwner(tx, session)
    const now = new Date()
    const revoked = await tx.browserSession.updateMany({
      where: {
        userId: user.id,
        sessionVersion: user.sessionVersion,
        revokedAt: null,
        expiresAt: { gt: now },
        ...(target !== 'all' && {
          id: target === 'others' ? { not: current.id } : target.id,
        }),
      },
      data: { revokedAt: now },
    })
    if (id && !revoked.count) throw new SecurityError('Session not found.', 404)
    if (target === 'all') await revokeSecuritySessions(tx, user.id)
    return {
      revokedCount: revoked.count,
      signedOut: target === 'all' || id === current.id,
    }
  })
  await recordAudit({
    action: id ? 'auth.session.revoked' : 'auth.sessions.revoked',
    category: 'authentication',
    actorId: session.user.id,
    actorName: session.user.name || session.user.id,
    targetType: 'session',
    targetId: id,
    details: { count: result.revokedCount, includesCurrent: result.signedOut },
  })
  return result
}

export async function signOutBrowserSession(userId: string, id: string) {
  const result = await prisma.browserSession.updateMany({
    where: { id, userId, revokedAt: null },
    data: { revokedAt: new Date() },
  })
  if (!result.count) return
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { name: true },
  })
  await recordAudit({
    action: 'auth.logout',
    category: 'authentication',
    actorId: userId,
    actorName: user?.name || userId,
    targetType: 'session',
    targetId: id,
  })
}

export async function listBrowserSessions(session: Session) {
  const sessions = await prisma.browserSession.findMany({
    where: {
      userId: session.user.id,
      sessionVersion: session.user.sessionVersion,
      revokedAt: null,
      expiresAt: { gt: new Date() },
    },
    orderBy: [{ lastSeenAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true,
      createdAt: true,
      lastSeenAt: true,
      expiresAt: true,
      authMethod: true,
      ipAddress: true,
      userAgent: true,
    },
  })
  return {
    sessions: sessions.map((row) => ({
      ...row,
      current: row.id === session.user.sessionId,
    })),
  }
}

export async function listLoginHistory(
  userId: string,
  outcome = 'all',
  cursor?: string
) {
  if (!['all', 'success', 'failure'].includes(outcome))
    throw new SecurityError('Invalid login outcome filter.')
  let before: { createdAt: Date; id: string } | undefined
  if (cursor) {
    if (cursor.length > 512) throw new SecurityError('Invalid history cursor.')
    try {
      const decoded = JSON.parse(
        Buffer.from(cursor, 'base64url').toString('utf8')
      )
      if (
        typeof decoded.id !== 'string' ||
        decoded.id.length > 100 ||
        typeof decoded.at !== 'string' ||
        !Number.isFinite(Date.parse(decoded.at))
      )
        throw new Error()
      before = { createdAt: new Date(decoded.at), id: decoded.id }
    } catch {
      throw new SecurityError('Invalid history cursor.')
    }
  }
  const rows = await prisma.loginAttempt.findMany({
    where: {
      userId,
      createdAt: { gte: new Date(Date.now() - LOGIN_HISTORY_DAYS * 86400000) },
      ...(outcome !== 'all' ? { outcome } : {}),
      ...(before
        ? {
            OR: [
              { createdAt: { lt: before.createdAt } },
              { createdAt: before.createdAt, id: { lt: before.id } },
            ],
          }
        : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 26,
    select: {
      id: true,
      createdAt: true,
      authMethod: true,
      outcome: true,
      ipAddress: true,
      userAgent: true,
    },
  })
  const attempts = rows.slice(0, 25)
  const last = attempts.at(-1)
  return {
    attempts,
    nextCursor:
      rows.length > 25 && last
        ? Buffer.from(
            JSON.stringify({ at: last.createdAt.toISOString(), id: last.id })
          ).toString('base64url')
        : null,
  }
}

/** Indexed bounded batches keep the history window, independent of sign-in availability. */
export async function cleanupSessionHistory() {
  await prisma.$executeRaw`
    WITH expired AS MATERIALIZED (
      SELECT "id" FROM "LoginAttempt" WHERE "createdAt" < (NOW() AT TIME ZONE 'UTC') - ${LOGIN_HISTORY_DAYS} * INTERVAL '1 day'
      ORDER BY "createdAt" LIMIT 1000 FOR UPDATE SKIP LOCKED
    ) DELETE FROM "LoginAttempt" USING expired WHERE "LoginAttempt"."id" = expired."id"
  `
  await prisma.$executeRaw`
    WITH expired AS MATERIALIZED (
      SELECT "id" FROM "BrowserSession" WHERE "expiresAt" < (NOW() AT TIME ZONE 'UTC') - ${LOGIN_HISTORY_DAYS} * INTERVAL '1 day'
      ORDER BY "expiresAt" LIMIT 1000 FOR UPDATE SKIP LOCKED
    ) DELETE FROM "BrowserSession" USING expired WHERE "BrowserSession"."id" = expired."id"
  `
}
