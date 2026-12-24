import { prisma } from '@/lib/database/prisma'
import { ADMIN_SCOPES } from '@/lib/integrations/bearer-routes'

import { adminConnectionCutoff, pastGrant } from './connections'
import { MAX_UNUSED_CLIENTS, UNUSED_CLIENT_HOURS } from './constants'

/** Rows one sweep statement takes at a time. */
export const SWEEP_BATCH = 1000
/** Batches of one kind a single run takes, so a run always ends. */
const MAX_BATCHES = 50

/**
 * Runs one sweep statement until a batch comes back short, and counts what
 * it removed. Every sweep statement takes only rows nobody holds
 * (`FOR UPDATE SKIP LOCKED`) and leaves the rest to the next run, so it is
 * never half of a deadlock (see the lock order in `connections.ts`).
 */
export async function inBatches(
  remove: () => Promise<number>
): Promise<number> {
  let removed = 0
  for (let batch = 0; batch < MAX_BATCHES; batch++) {
    const count = await remove()
    removed += count
    if (count < SWEEP_BATCH) break
  }
  return removed
}

/**
 * Removes what agent sign-in leaves behind: expired codes and token pairs,
 * registrations nobody approved within a day or beyond the newest 500, and
 * connections that ended, lost their last pair or outlived an administration
 * grant. Registering needs no account, so that table is bounded here; an
 * approved registration is kept, because its client may sign in again with the
 * `client_id` it remembers.
 *
 * The cascades never wait either. Whatever changes a pair holds its
 * connection's row first, and approving a registration holds its row while
 * the first code is written, so both are passed over here.
 *
 * Times are compared as UTC without a zone, which is how Prisma keeps them;
 * otherwise the answer would follow the database session's time zone.
 */
export async function cleanUpSignIn(now = new Date()) {
  const unusedSince = new Date(
    now.getTime() - UNUSED_CLIENT_HOURS * 60 * 60_000
  )
  const codes = await inBatches(
    () => prisma.$executeRaw`
      WITH gone AS MATERIALIZED (
        SELECT "hash" FROM "OAuthCode"
        WHERE "expiresAt" <= (${now}::timestamptz AT TIME ZONE 'UTC')
        ORDER BY "hash" LIMIT ${SWEEP_BATCH} FOR UPDATE SKIP LOCKED
      )
      DELETE FROM "OAuthCode" USING gone
      WHERE "OAuthCode"."hash" = gone."hash"
    `
  )
  // A registration approved while this runs has its row held, or is seen as
  // approved once the row is taken: either way it stays.
  const stale = await inBatches(
    () => prisma.$executeRaw`
      WITH gone AS MATERIALIZED (
        SELECT "id" FROM "OAuthClient"
        WHERE "usedAt" IS NULL
          AND "createdAt" <= (${unusedSince}::timestamptz AT TIME ZONE 'UTC')
        ORDER BY "id" LIMIT ${SWEEP_BATCH} FOR UPDATE SKIP LOCKED
      )
      DELETE FROM "OAuthClient" USING gone
      WHERE "OAuthClient"."id" = gone."id" AND "OAuthClient"."usedAt" IS NULL
    `
  )
  // The newest 500 are only read; the rows taken are the ones beyond them.
  const evicted = await inBatches(
    () => prisma.$executeRaw`
      WITH gone AS MATERIALIZED (
        SELECT "id" FROM "OAuthClient"
        WHERE "usedAt" IS NULL AND "id" IN (
          SELECT "id" FROM "OAuthClient"
          WHERE "usedAt" IS NULL
          ORDER BY "createdAt" DESC, "id" DESC
          OFFSET ${MAX_UNUSED_CLIENTS}
        )
        ORDER BY "id" LIMIT ${SWEEP_BATCH} FOR UPDATE SKIP LOCKED
      )
      DELETE FROM "OAuthClient" USING gone
      WHERE "OAuthClient"."id" = gone."id" AND "OAuthClient"."usedAt" IS NULL
    `
  )
  const pairs = await inBatches(
    () => prisma.$executeRaw`
      WITH gone AS MATERIALIZED (
        SELECT "id" FROM "AgentToken"
        WHERE "refreshExpiresAt" <= (${now}::timestamptz AT TIME ZONE 'UTC')
        ORDER BY "id" LIMIT ${SWEEP_BATCH} FOR UPDATE SKIP LOCKED
      )
      DELETE FROM "AgentToken" USING gone
      WHERE "AgentToken"."id" = gone."id"
    `
  )
  // Connections are audited: the rows are taken here, and then removed
  // through the audited delete, which records each one it removes. It locks
  // the rows it is given, and these are already this transaction's.
  const adminCutoff = adminConnectionCutoff(now)
  const adminScopes: string[] = [...ADMIN_SCOPES]
  const connections = await inBatches(() =>
    prisma.$transaction(async (tx) => {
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
        ORDER BY c."id" LIMIT ${SWEEP_BATCH} FOR UPDATE OF c SKIP LOCKED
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
  )
  return { codes, clients: stale + evicted, pairs, connections }
}
