import type { Prisma } from '@prisma/client'

import { viaDirectPool } from '@/lib/database/pg'
import { prisma } from '@/lib/database/prisma'
import { getEmailConfig } from '@/lib/email/config'
import { requiresEmailVerification } from '@/lib/email/policy'
import type { EmailConfig } from '@/lib/email/schema'
import type { RoleSummary } from '@/lib/permissions/catalog'
import { EVERYONE_ROLE } from '@/lib/permissions/policy'
import {
  type UserAccess,
  combineAccess,
  roleSelect,
} from '@/lib/permissions/server'
import { oncePerRequest } from '@/lib/runtime/request-scope'

import type { AuthJWT } from './jwt'
import { findBrowserSession } from './sessions'

/** What authenticating a request reads about its account. */
export const accountSelect = {
  id: true,
  name: true,
  email: true,
  image: true,
  sessionVersion: true,
  passkeyRequired: true,
  emailVerified: true,
  emailVerifiedFor: true,
  emailVerificationSource: true,
  emailExempt: true,
  createdAt: true,
  storageUsed: true,
  urlId: true,
  vanityId: true,
  randomizeFileUrls: true,
  roles: { select: roleSelect },
} satisfies Prisma.UserSelect

type AccountRow = Prisma.UserGetPayload<{ select: typeof accountSelect }>

/** An account's row and the role everyone holds, read together. */
export type AccountRead = AccountRow & { everyone: RoleSummary | null }

const roleJson = (role: string) =>
  `json_build_object(${Object.keys(roleSelect)
    .map((field) => `'${field}', ${role}."${field}"`)
    .join(', ')})`

/** `AccountRead` as columns of `"User" u`. */
export const ACCOUNT_COLUMNS = `${Object.keys(accountSelect)
  .filter((field) => field !== 'roles')
  .map((field) => `u."${field}"`)
  .join(', ')},
  coalesce((SELECT json_agg(${roleJson('r')}) FROM "_RoleToUser" x JOIN "Role" r ON r."id" = x."A" WHERE x."B" = u."id"), '[]') AS "roles",
  (SELECT ${roleJson('e')} FROM "Role" e WHERE e."systemKey" = '${EVERYONE_ROLE}') AS "everyone"`

export type Account = Omit<AccountRow, 'roles'> & {
  access: UserAccess
  /** The account must verify its email address before it may use Flare. */
  emailAccessRequired: boolean
}

/**
 * The role everyone holds. Deduplicated per request so role revocations take
 * effect immediately across all replicas.
 */
export function everyoneRole(): Promise<RoleSummary | null> {
  return oncePerRequest('account:everyone-role', () =>
    prisma.role.findUnique({
      where: { systemKey: EVERYONE_ROLE },
      select: roleSelect,
    })
  )
}

/**
 * What every account's access also depends on: the role everyone holds and
 * the email policy. Start it beside the read of the account's own row.
 */
export function accountPolicy(): Promise<[RoleSummary | null, EmailConfig]> {
  return Promise.all([everyoneRole(), getEmailConfig()])
}

export function accountFrom(
  { roles, ...user }: AccountRow,
  [everyone, emailConfig]: Awaited<ReturnType<typeof accountPolicy>>
): Account {
  return {
    ...user,
    access: combineAccess(roles, everyone),
    emailAccessRequired: requiresEmailVerification(user, emailConfig),
  }
}

async function accountWithPrisma(
  where: Prisma.UserWhereUniqueInput
): Promise<AccountRead | null> {
  const [user, everyone] = await Promise.all([
    prisma.user.findUnique({ where, select: accountSelect }),
    everyoneRole(),
  ])
  return user && { ...user, everyone }
}

/** An account with its roles and email standing, read together. */
export async function loadAccount(
  where: { id: string } | { uploadToken: string }
): Promise<Account | null> {
  const [column, value] =
    'id' in where ? ['id', where.id] : ['uploadToken', where.uploadToken]
  // The settings are read outside the pool's callback, where an error of
  // theirs would pause the pool for every request.
  const [found, emailConfig] = await Promise.all([
    viaDirectPool(
      async (query) => {
        const [row] = await query<AccountRead>(
          `SELECT ${ACCOUNT_COLUMNS} FROM "User" u WHERE u."${column}" = $1`,
          [value]
        )
        return row ?? null
      },
      () => accountWithPrisma(where)
    ),
    getEmailConfig(),
  ])
  if (!found) return null
  const { everyone, ...user } = found
  return accountFrom(user, [everyone, emailConfig])
}

/**
 * The account a browser session belongs to, read once for each request: the
 * session's token, its permissions and the route's own check all use the same
 * rows. A route that must see a change it just made reads the database itself.
 */
export function sessionAccount(userId: string): Promise<Account | null> {
  return oncePerRequest(`account:${userId}`, () => loadAccount({ id: userId }))
}

/**
 * The live browser session a sign-in token names and its account, in one
 * read, or null when either is gone. `sessionAccount` answers with the same
 * account for the rest of the request.
 */
export async function findSignIn(token: AuthJWT) {
  const { id, sessionId, sessionVersion } = token
  if (!sessionId) return null
  const [found, emailConfig] = await Promise.all([
    viaDirectPool(
      async (query) => {
        const [row] = await query<
          AccountRead & { sessionId: string; lastSeenAt: Date; expiresAt: Date }
        >(
          `SELECT ${ACCOUNT_COLUMNS}, s."id" AS "sessionId", s."lastSeenAt", s."expiresAt"
           FROM "User" u JOIN "BrowserSession" s ON s."userId" = u."id"
           WHERE u."id" = $1 AND s."id" = $2 AND s."sessionVersion" = $3 AND s."revokedAt" IS NULL
             AND s."expiresAt" > $4::text::timestamptz AT TIME ZONE 'UTC'`,
          [id, sessionId, sessionVersion, new Date().toISOString()]
        )
        if (!row) return null
        const { sessionId: _, lastSeenAt, expiresAt, ...user } = row
        return {
          user,
          browserSession: { id: sessionId, userId: id, lastSeenAt, expiresAt },
        }
      },
      async () => {
        const [user, browserSession] = await Promise.all([
          accountWithPrisma({ id }),
          findBrowserSession(id, sessionId, sessionVersion),
        ])
        return user && browserSession && { user, browserSession }
      }
    ),
    getEmailConfig(),
  ])
  if (!found) return null
  const { everyone, ...user } = found.user
  const account = accountFrom(user, [everyone, emailConfig])
  void oncePerRequest(`account:${id}`, async () => account)
  return { account, browserSession: found.browserSession }
}
