import type { Prisma } from '@prisma/client'

import type { ArchiveActor } from '@/lib/archives/http'
import type { SharedArchiveAccess } from '@/lib/archives/sharing'
import { sharedSourceSelect } from '@/lib/archives/source'
import { readConfig } from '@/lib/config'
import { prisma } from '@/lib/database/prisma'
import { requiresEmailVerification } from '@/lib/email/policy'
import { MCP_SCOPE, holdsAdminScope } from '@/lib/integrations/bearer-routes'
import { tokenUsable } from '@/lib/integrations/tokens'
import { connectionHolds } from '@/lib/oauth/connections'
import { hasPermission } from '@/lib/permissions/catalog'
import { getUserAccess } from '@/lib/permissions/server'

import type { AgentPrincipal } from './auth'
import {
  TOOL_CATALOG,
  type ToolName,
  type ToolRow,
  moderationAllowed,
} from './catalog'
import { ToolError } from './tool'

type Transaction = Prisma.TransactionClient

/**
 * Whether the credential behind `principal`, read through `tx` as it is now,
 * may still use `scopes` over MCP.
 *
 * The answer cannot go stale before the transaction ends: a connection's row
 * is locked from here to the commit, and a named token's must be already, by
 * the upload or by `archiveActor`. Nothing is published after a credential's
 * end has committed.
 */
export async function credentialHolds(
  tx: Transaction,
  principal: AgentPrincipal,
  scopes: readonly string[]
): Promise<boolean> {
  const connectionId = principal.user.agentConnection?.id
  const tokenId = principal.user.apiToken?.id
  let live = false
  if (connectionId) live = await connectionHolds(tx, connectionId, scopes)
  else if (tokenId) {
    const token = await tx.apiToken.findUnique({ where: { id: tokenId } })
    const held = new Set(token?.scopes)
    live = Boolean(
      token &&
      (!principal.tokenHash || token.hash === principal.tokenHash) &&
      tokenUsable(token) &&
      [MCP_SCOPE, ...scopes].every((scope) => held.has(scope))
    )
  }
  if (!live) return false
  const config = await readConfig(tx)
  const { mcp } = config.settings.general
  // An administration scope counts only while administration is on.
  if (!mcp.enabled || (!mcp.administration && holdsAdminScope(scopes)))
    return false
  const savedEmail = config.settings.email
  if (savedEmail && tx.user) {
    const envEnabled = process.env.FLARE_EMAIL_ENABLED
    const envMode = process.env.FLARE_EMAIL_VERIFICATION_MODE
    const envTrustOidc = process.env.FLARE_EMAIL_VERIFICATION_TRUST_OIDC
    const effectiveEmail =
      envEnabled !== undefined ||
      envMode !== undefined ||
      envTrustOidc !== undefined
        ? {
            ...savedEmail,
            enabled:
              envEnabled !== undefined
                ? envEnabled === 'true'
                : savedEmail.enabled,
            verification: {
              ...savedEmail.verification,
              mode:
                envMode === 'off' ||
                envMode === 'new_users' ||
                envMode === 'all_users'
                  ? envMode
                  : savedEmail.verification.mode,
              trustOidc:
                envTrustOidc !== undefined
                  ? envTrustOidc === 'true'
                  : savedEmail.verification.trustOidc,
            },
          }
        : savedEmail
    if (
      effectiveEmail.enabled &&
      (effectiveEmail.verification?.mode === 'new_users' ||
        effectiveEmail.verification?.mode === 'all_users')
    ) {
      const account = await tx.user.findUnique({
        where: { id: principal.user.id },
        select: {
          email: true,
          emailVerified: true,
          emailVerifiedFor: true,
          emailVerificationSource: true,
          emailExempt: true,
          createdAt: true,
        },
      })
      if (!account || requiresEmailVerification(account, effectiveEmail))
        return false
    }
  }
  return true
}

/** A named token's row, held so that nothing ends or edits it before the commit. */
async function holdToken(tx: Transaction, principal: AgentPrincipal) {
  const tokenId = principal.user.apiToken?.id
  if (tokenId)
    await tx.$queryRaw`SELECT "id" FROM "ApiToken" WHERE "id" = ${tokenId} FOR SHARE`
}

const ENDED =
  'This connection was disconnected, lost the access this call needs, or the MCP server was turned off while the call was running.'

/**
 * The account an agent acts as, as the archive services take it. They run
 * `authorize` in the transaction that publishes what they made, after the
 * role lock and the account's row (the order is in
 * `lib/oauth/connections.ts`), and when they recheck a slow read.
 */
export async function archiveActor(
  principal: AgentPrincipal,
  tool: ToolName
): Promise<ArchiveActor> {
  const { scopes, annotations } = TOOL_CATALOG[tool]
  const account = await prisma.user.findUnique({
    where: { id: principal.user.id },
    select: { sessionVersion: true },
  })
  if (!account) throw new ToolError('This account no longer exists.', 'denied')
  return {
    user: principal.user,
    sessionVersion: account.sessionVersion,
    async authorize(tx) {
      // An upload holds its token's row before it asks; nothing has here yet.
      await holdToken(tx, principal)
      if (!(await credentialHolds(tx, principal, scopes)))
        throw new ToolError(
          `${ENDED}${annotations.readOnly ? '' : ' Nothing was created.'}`,
          'denied'
        )
    },
  }
}

/**
 * The last check on a moderator's read of another account's archive: the
 * credential and the role still hold what moderating with `tool` needs. The
 * archive reader runs it when it rechecks access.
 */
export function moderatorCheck(principal: AgentPrincipal, tool: ToolName) {
  const { moderation }: ToolRow = TOOL_CATALOG[tool]
  if (!moderation) throw new Error(`${tool} has no moderator mode`)
  return async (tx: Transaction) => {
    await holdToken(tx, principal)
    const held = await credentialHolds(tx, principal, moderation.scopes)
    const access = held ? await getUserAccess(principal.user.id, tx) : null
    if (
      !access ||
      !moderationAllowed(tool, {
        scopes: moderation.scopes,
        can: (permission) => hasPermission(access, permission),
      })
    )
      throw new ToolError(
        "This connection was disconnected, lost the access to other accounts' content this call needs, or administration through MCP was turned off while the call was running.",
        'denied'
      )
  }
}

/**
 * A moderator's standing to read an archive of `accountId`. The viewer is the
 * moderator, so every recheck reads the moderator's role, never the owner's,
 * and no password stands in for it. Null when the account has no such file.
 */
export async function moderatorArchiveAccess(
  principal: AgentPrincipal,
  accountId: string,
  fileId: string
): Promise<SharedArchiveAccess | null> {
  const [file, viewer] = await Promise.all([
    prisma.file.findFirst({
      where: { id: fileId, userId: accountId },
      select: sharedSourceSelect,
    }),
    prisma.user.findUnique({
      where: { id: principal.user.id },
      select: { sessionVersion: true },
    }),
  ])
  if (!file || !viewer) return null
  return {
    file,
    viewer: {
      id: principal.user.id,
      sessionVersion: viewer.sessionVersion,
      // The reader names the audit actor again when it checks the viewer;
      // with this the call stays recorded under the agent that made it.
      credential: principal.user.apiToken?.id ?? principal.credentialKey,
    },
    verifiedPasswordHash: null,
    passwordChecked: false,
    // A slow read is rechecked against what moderating needs, not only the
    // moderator's role.
    authorize: moderatorCheck(principal, 'read_file'),
  }
}
