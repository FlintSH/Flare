import { prisma } from '@/lib/database/prisma'
import { ADMIN_SCOPES } from '@/lib/integrations/bearer-routes'

import { adminConnectionCutoff, pastGrant } from './connections'
import { MAX_UNUSED_CLIENTS, UNUSED_CLIENT_HOURS } from './constants'

export const CLEANUP_BATCH_LIMIT = 1000

/**
 * Removes what agent sign-in leaves behind; the periodic maintenance runs it:
 * expired codes and token pairs, registrations nobody approved within a day
 * or beyond the newest 500, and connections that ended, have no pair left or
 * hold an administration scope past its 30 days.
 *
 * Every statement takes only rows nobody holds and leaves the rest to the
 * next run. It never waits, so it cannot deadlock with a sign-out everywhere,
 * which takes the same rows in another order. Times are compared as UTC
 * without a zone, as Prisma keeps them, whatever zone the session is in.
 */
export async function cleanUpSignIn(now = new Date()) {
  const unusedSince = new Date(
    now.getTime() - UNUSED_CLIENT_HOURS * 60 * 60_000
  )
  const codes = await prisma.$executeRaw`
    WITH gone AS MATERIALIZED (
      SELECT "hash" FROM "OAuthCode"
      WHERE "expiresAt" <= (${now}::timestamptz AT TIME ZONE 'UTC')
      ORDER BY "hash" LIMIT ${CLEANUP_BATCH_LIMIT} FOR UPDATE SKIP LOCKED
    )
    DELETE FROM "OAuthCode" USING gone
    WHERE "OAuthCode"."hash" = gone."hash"
  `
  // An approval holds the registration's row while it sets `usedAt`.
  const clients = await prisma.$executeRaw`
    WITH gone AS MATERIALIZED (
      SELECT "id" FROM "OAuthClient"
      WHERE "usedAt" IS NULL AND (
        "createdAt" <= (${unusedSince}::timestamptz AT TIME ZONE 'UTC')
        OR "id" IN (
          SELECT "id" FROM "OAuthClient"
          WHERE "usedAt" IS NULL
          ORDER BY "createdAt" DESC, "id" DESC
          OFFSET ${MAX_UNUSED_CLIENTS}
        )
      )
      ORDER BY "id" LIMIT ${CLEANUP_BATCH_LIMIT} FOR UPDATE SKIP LOCKED
    )
    DELETE FROM "OAuthClient" USING gone
    WHERE "OAuthClient"."id" = gone."id" AND "OAuthClient"."usedAt" IS NULL
  `
  const pairs = await prisma.$executeRaw`
    WITH gone AS MATERIALIZED (
      SELECT "id" FROM "AgentToken"
      WHERE "refreshExpiresAt" <= (${now}::timestamptz AT TIME ZONE 'UTC')
      ORDER BY "id" LIMIT ${CLEANUP_BATCH_LIMIT} FOR UPDATE SKIP LOCKED
    )
    DELETE FROM "AgentToken" USING gone
    WHERE "AgentToken"."id" = gone."id"
  `
  // Connections are audited, so the rows taken here go through the audited
  // delete, which records each one. The limit keeps a large backlog inside the
  // transaction's time limit.
  const adminCutoff = adminConnectionCutoff(now)
  const adminScopes: string[] = [...ADMIN_SCOPES]
  const connections = await prisma.$transaction(async (tx) => {
    const free = await tx.$queryRaw<{ id: string }[]>`
      SELECT c."id" FROM "AgentConnection" AS c
      WHERE c."revokedAt" IS NOT NULL
        OR NOT EXISTS (
          SELECT 1 FROM "AgentToken" AS t WHERE t."connectionId" = c."id"
        )
        OR (
          c."scopes" && ${adminScopes}::text[]
          AND c."createdAt" <= (${adminCutoff}::timestamptz AT TIME ZONE 'UTC')
        )
      ORDER BY c."id" LIMIT ${CLEANUP_BATCH_LIMIT} FOR UPDATE OF c SKIP LOCKED
    `
    if (!free.length) return 0
    const { count } = await tx.agentConnection.deleteMany({
      where: {
        id: { in: free.map(({ id }) => id) },
        OR: [
          { revokedAt: { not: null } },
          { tokens: { none: {} } },
          pastGrant(now),
        ],
      },
    })
    return count
  })
  return { codes, clients, pairs, connections }
}
