import type { Prisma } from '@prisma/client'

import type { AuthenticatedUser } from '@/lib/auth/api-auth'
import { DEFAULT_CONFIG, configSchema } from '@/lib/config'
import { resolvePermissions } from '@/lib/permissions/catalog'
import { EVERYONE_ROLE } from '@/lib/permissions/policy'

type StateRow = {
  config: unknown
  urlId: string
  storageUsed: number
  granted: string[]
  tokenId: string | null
  tokenProfileId: string | null
  tokenExpiresAt: Date | null
  tokenRevokedAt: Date | null
  urlTaken: boolean
  filenameRules: boolean
  webhooks: boolean
}

/**
 * Everything publishing an upload checks again, read at once, or null when the
 * account is gone. The caller holds the settings, role and account locks, taken
 * in statements of their own: one that waited for a lock would answer from
 * before the wait. The token's row is held to the commit, so revoking it is
 * either seen here or waits until the file is published.
 */
export async function publishState(
  tx: Pick<Prisma.TransactionClient, '$queryRaw'>,
  user: Pick<AuthenticatedUser, 'id' | 'apiToken'>,
  urlName: string
) {
  const [row] = await tx.$queryRaw<StateRow[]>`
    SELECT account."urlId", account."storageUsed",
      (SELECT "value" FROM "Config" WHERE "key" = 'flare_config') AS "config",
      ARRAY(
        SELECT unnest("permissions") FROM "Role"
        WHERE "systemKey" = ${EVERYONE_ROLE} OR "id" IN (
          SELECT "A" FROM "_RoleToUser" WHERE "B" = account."id"
        )
      ) AS "granted",
      token."id" AS "tokenId", token."profileId" AS "tokenProfileId",
      token."expiresAt" AS "tokenExpiresAt", token."revokedAt" AS "tokenRevokedAt",
      EXISTS (
        SELECT 1 FROM "File"
        WHERE "urlPath" = '/' || account."urlId" || '/' || ${urlName}
      ) AS "urlTaken",
      EXISTS (
        SELECT 1 FROM "VaultTag"
        WHERE "userId" = account."id" AND "ruleSource" = 'filename'
      ) AS "filenameRules",
      EXISTS (
        SELECT 1 FROM "Webhook" WHERE "userId" = account."id" AND "enabled"
      ) AS "webhooks"
    FROM "User" account
    LEFT JOIN LATERAL (
      SELECT "id", "profileId", "expiresAt", "revokedAt" FROM "ApiToken"
      WHERE "id" = ${user.apiToken?.id ?? null} FOR SHARE
    ) token ON true
    WHERE account."id" = ${user.id}
  `
  if (!row) return null
  return {
    config:
      row.config === null ? DEFAULT_CONFIG : configSchema.parse(row.config),
    access: { permissions: resolvePermissions([{ permissions: row.granted }]) },
    urlId: row.urlId,
    storageUsed: row.storageUsed,
    token:
      row.tokenId === null
        ? null
        : {
            profileId: row.tokenProfileId,
            expiresAt: row.tokenExpiresAt,
            revokedAt: row.tokenRevokedAt,
          },
    urlTaken: row.urlTaken,
    filenameRules: row.filenameRules,
    webhooks: row.webhooks,
  }
}
