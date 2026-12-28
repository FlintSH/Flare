import type { ApiToken, Prisma } from '@prisma/client'

import { setAuditActor } from '@/lib/audit'
import { getAccessSession } from '@/lib/auth'
import {
  type ConfigRevision,
  noteRequestConfigRevision,
  withConfigRevision,
} from '@/lib/config'
import { viaDirectPool } from '@/lib/database/pg'
import { prisma } from '@/lib/database/prisma'
import { getEmailConfig } from '@/lib/email/config'
import { requestPathname } from '@/lib/http/request'
import { requiredApiScope } from '@/lib/integrations/bearer-routes'
import {
  TOKEN_PREFIX,
  hashApiToken,
  tokenUsable,
} from '@/lib/integrations/tokens'
import type { RoleSummary } from '@/lib/permissions/catalog'

import {
  ACCOUNT_COLUMNS,
  type Account,
  type AccountRead,
  accountForSession,
  accountFrom,
  accountSelect,
  everyoneRole,
  loadAccount,
  sessionAccount,
} from './account'

export type AuthenticatedUser = {
  id: string
  storageUsed: number
  urlId: string
  vanityId: string | null
  permissions: string[]
  roles: RoleSummary[]
  randomizeFileUrls: boolean
  /**
   * The browser session cookie, a named token, the legacy upload token, or
   * an agent that signed in through the browser. The last one exists only on
   * the MCP endpoint: nothing here ever answers it.
   */
  credential: 'session' | 'token' | 'upload-token' | 'agent'
  apiToken?: {
    id: string
    scopes: string[]
    profileId: string | null
    /**
     * The token's own upload settings as stored, or null without any. Any
     * value fixes what the token uploads with; uploads read it with
     * `tokenUploadOptions`.
     */
    uploadOptions?: Prisma.JsonValue | null
  }
  /** The connection an agent credential belongs to, and what this request may do with it. */
  agentConnection?: { id: string; scopes: string[] }
}

const LAST_USED_TOUCH_INTERVAL_MS = 60_000

type TokenRead = Pick<
  ApiToken,
  | 'id'
  | 'scopes'
  | 'profileId'
  | 'uploadOptions'
  | 'expiresAt'
  | 'revokedAt'
  | 'lastUsedAt'
>

type TokenFound = {
  token: TokenRead
  user: Omit<AccountRead, 'everyone'>
  everyone: RoleSummary | null
}

/** A named token and its account, in one read. */
function findToken(hash: string) {
  return viaDirectPool<
    | {
        direct: true
        found: TokenFound | null
        configRev: ConfigRevision | null
      }
    | {
        direct: false
        found: TokenFound | null
        emailConfig: Awaited<ReturnType<typeof getEmailConfig>>
      }
  >(
    async (query) => {
      const [row] = await query<
        AccountRead &
          Omit<TokenRead, 'id'> & {
            tokenId: string
            configId: string | null
            configXmin: string | null
          }
      >(
        `SELECT ${ACCOUNT_COLUMNS}, t."id" AS "tokenId", to_json(t."scopes") AS "scopes",
           t."profileId", t."uploadOptions", t."expiresAt", t."revokedAt", t."lastUsedAt",
           c."id" AS "configId", c.xmin::text AS "configXmin"
         FROM "ApiToken" t JOIN "User" u ON u."id" = t."userId"
         LEFT JOIN "Config" c ON c."key" = 'flare_config'
         WHERE t."hash" = $1`,
        [hash]
      )
      if (!row) return { direct: true, found: null, configRev: null }
      const { configId, configXmin, ...rest } = row
      return {
        direct: true,
        found: {
          token: { ...rest, id: rest.tokenId },
          user: rest,
          everyone: rest.everyone,
        },
        configRev:
          configId && configXmin ? { id: configId, xmin: configXmin } : null,
      }
    },
    async () => {
      const [token, everyone, emailConfig] = await Promise.all([
        prisma.apiToken.findUnique({
          where: { hash },
          include: { user: { select: accountSelect } },
        }),
        everyoneRole(),
        getEmailConfig(),
      ])
      return {
        direct: false,
        found: token ? { token, user: token.user, everyone } : null,
        emailConfig,
      }
    }
  )
}

export async function getAuthenticatedUser(
  req: Request
): Promise<AuthenticatedUser | null> {
  // HTTP authentication schemes are case-insensitive; token values are not.
  const authHeader = req.headers.get('authorization')
  const suppliedToken = authHeader
    ? /^Bearer +(.+)$/i.exec(authHeader)?.[1]
    : undefined
  // A named bearer token always uses its own authority, even if cookies coexist.
  if (suppliedToken?.startsWith(TOKEN_PREFIX)) {
    const requiredScope = requiredApiScope(req.method, requestPathname(req))
    if (!requiredScope) return null
    const result = await findToken(hashApiToken(suppliedToken))
    const found = result.found
    const token = found?.token
    if (!token || !tokenUsable(token) || !token.scopes.includes(requiredScope))
      return null
    const emailConfig = result.direct
      ? (noteRequestConfigRevision(result.configRev),
        await withConfigRevision(result.configRev, getEmailConfig))
      : result.emailConfig
    const account = accountFrom(found.user, [found.everyone, emailConfig])
    if (account.emailAccessRequired) return null
    setAuditActor({ id: account.id, name: account.name, tokenId: token.id })
    // Best-effort activity metadata must not make an otherwise valid request fail.
    // Debounce writes to once per minute (mirroring BrowserSession.lastSeenAt) to
    // avoid row-lock and WAL contention under concurrent bearer traffic.
    const now = new Date()
    if (
      !token.lastUsedAt ||
      now.getTime() - token.lastUsedAt.getTime() >= LAST_USED_TOUCH_INTERVAL_MS
    ) {
      const cutoff = new Date(now.getTime() - LAST_USED_TOUCH_INTERVAL_MS)
      // Like a session's activity, it never waits for a locked row.
      await viaDirectPool<unknown>(
        (query) =>
          query(
            `UPDATE "ApiToken" SET "lastUsedAt" = $2::text::timestamptz AT TIME ZONE 'UTC'
             WHERE "id" = (
               SELECT "id" FROM "ApiToken"
               WHERE "id" = $1 AND ("lastUsedAt" IS NULL OR "lastUsedAt" < $3::text::timestamptz AT TIME ZONE 'UTC')
               FOR NO KEY UPDATE SKIP LOCKED
             )`,
            [token.id, now.toISOString(), cutoff.toISOString()],
            'write'
          ),
        () =>
          prisma.apiToken.update({
            where: { id: token.id },
            data: { lastUsedAt: now },
          })
      ).catch(() => {})
    }
    return {
      ...authenticated(account, 'token'),
      apiToken: {
        id: token.id,
        scopes: token.scopes,
        profileId: token.profileId,
        uploadOptions: token.uploadOptions,
      },
    }
  }
  const session = await getAccessSession(req)
  if (session?.user) {
    const cached = accountForSession(session)
    if (cached) return authenticated(cached, 'session')
    return accountUser(await sessionAccount(session.user.id), 'session')
  }
  if (suppliedToken)
    return accountUser(
      await loadAccount({ uploadToken: suppliedToken }),
      'upload-token'
    )
  return null
}

/** An account as a request's authenticated user, under the credential that proved it. */
export function authenticated(
  { id, storageUsed, urlId, vanityId, randomizeFileUrls, access }: Account,
  credential: AuthenticatedUser['credential']
): AuthenticatedUser {
  return {
    id,
    storageUsed,
    urlId,
    vanityId,
    ...access,
    randomizeFileUrls,
    credential,
  }
}

/** The account behind a browser session or the legacy upload token, unless it must verify its email first. */
function accountUser(
  account: Account | null,
  credential: 'session' | 'upload-token'
): AuthenticatedUser | null {
  if (!account || account.emailAccessRequired) return null
  setAuditActor({ id: account.id, name: account.name })
  return authenticated(account, credential)
}
