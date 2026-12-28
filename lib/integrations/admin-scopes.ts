import { Prisma } from '@prisma/client'

import { recordAudit } from '@/lib/audit'
import { pastGrant, revokeConnection } from '@/lib/oauth/connections'

import { ADMIN_SCOPES } from './bearer-routes'

/**
 * Why the scopes are taken away: administration was turned off, or it was
 * turned on while some row still held one, which nothing should have let
 * happen while it was off.
 */
export type StripReason = 'administration-off' | 'administration-on'

/**
 * Takes every administration scope away from every credential: named tokens,
 * sign-in connections, their token pairs, and codes not yet redeemed. A
 * credential left with no scope keeps working with what remains.
 *
 * The caller holds the settings lock, which every grant of such a scope takes
 * before any row, so a grant either finished before this and is stripped here
 * or waits and sees the setting this saves. The rows are then taken in the
 * order of `lib/oauth/connections.ts`.
 */
export async function stripAdminScopes(
  tx: Prisma.TransactionClient,
  reason: StripReason
): Promise<void> {
  const scopes: string[] = [...ADMIN_SCOPES]
  // The row's scopes in their order, without the administration scopes.
  const others = Prisma.sql`ARRAY(
    SELECT kept.scope FROM unnest("scopes") WITH ORDINALITY AS kept(scope, n)
    WHERE NOT kept.scope = ANY(${scopes}::text[]) ORDER BY kept.n
  )`
  const tokens = await tx.$executeRaw`
    UPDATE "ApiToken" SET "scopes" = ${others}
    WHERE "scopes" && ${scopes}::text[]
  `
  // A connection past the 30 days of its administration grant has ended,
  // and taking the scope away would bring it back. It is ended the way a
  // disconnect ends one, with its token pairs and transfer URLs; only the
  // connections still within their 30 days lose the scopes. Both lists are
  // read at one moment, so a connection crossing the line between them is
  // in neither, keeps its scopes, and stays refused until the sweep.
  const now = new Date()
  const ended = await tx.agentConnection.findMany({
    where: { revokedAt: null, ...pastGrant(now) },
    select: { id: true },
    orderBy: { id: 'asc' },
  })
  for (const { id } of ended) await revokeConnection(tx, { id }, 'expired')
  const within = await tx.agentConnection.findMany({
    where: {
      revokedAt: null,
      scopes: { hasSome: scopes },
      NOT: pastGrant(now),
    },
    select: { id: true },
    orderBy: { id: 'asc' },
  })
  const withinIds = within.map(({ id }) => id)
  const connections = withinIds.length
    ? await tx.$executeRaw`
        WITH locked AS MATERIALIZED (
          SELECT "id" FROM "AgentConnection"
          WHERE "id" = ANY(${withinIds}::text[])
          ORDER BY "id" FOR UPDATE
        )
        UPDATE "AgentConnection" SET "scopes" = ${others}
        FROM locked
        WHERE "AgentConnection"."id" = locked."id"
          AND "AgentConnection"."revokedAt" IS NULL
          AND "AgentConnection"."scopes" && ${scopes}::text[]
      `
    : 0
  const pairs = await tx.$executeRaw`
    UPDATE "AgentToken" SET "scopes" = ${others}
    WHERE "scopes" && ${scopes}::text[]
  `
  await tx.$executeRaw`
    UPDATE "OAuthCode" SET "scopes" = ${others}
    WHERE "scopes" && ${scopes}::text[]
  `
  // These statements go around the audit of single writes, so the event is
  // recorded here. It is written once the transaction commits.
  const count = tokens + connections + pairs
  if (count > 0)
    await recordAudit({
      action: 'mcp.administration.scopesRemoved',
      category: 'mcp',
      details: { count, reason },
    })
}
