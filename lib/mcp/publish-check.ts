import type { Prisma } from '@prisma/client'

import type { ArchiveActor } from '@/lib/archives/http'
import type { SharedArchiveAccess } from '@/lib/archives/sharing'
import { readConfig } from '@/lib/config'
import { prisma } from '@/lib/database/prisma'
import { MCP_SCOPE, holdsAdminScope } from '@/lib/integrations/bearer-routes'
import { tokenUsable } from '@/lib/integrations/tokens'
import { connectionHolds } from '@/lib/oauth/connections'
import { type Permission, hasPermission } from '@/lib/permissions/catalog'
import { getUserAccess } from '@/lib/permissions/server'

import type { AgentPrincipal } from './auth'
import {
  TOOL_CATALOG,
  type ToolName,
  type ToolNeeds,
  type ToolRow,
  missingNeeds,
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
      tokenUsable(token) &&
      [MCP_SCOPE, ...scopes].every((scope) => held.has(scope))
    )
  }
  if (!live) return false
  const { mcp } = (await readConfig(tx)).settings.general
  // An administration scope counts only while administration is on.
  return mcp.enabled && (mcp.administration || !holdsAdminScope(scopes))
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
 * Refuses a save whose call lost its access since it began. `needs` is what
 * the tool and every effect the call required ask for. Read through `tx`,
 * as things are now, the credential must be live and hold every scope among
 * them with the server on (and administration on, for an `admin:*` scope),
 * and the account's role every permission.
 *
 * The caller holds the role lock and the account's row, in that order, so
 * the role cannot change before the commit, and the credential's row is
 * taken here and held as long. Disconnecting the agent, removing a
 * permission from it or changing the role therefore either committed before
 * this read, and refuses the save, or waits for it. The refusal says why;
 * the tool adds what was and was not saved.
 */
export async function stillAllowed(
  tx: Transaction,
  principal: AgentPrincipal,
  needs: readonly ToolNeeds[]
): Promise<void> {
  await holdToken(tx, principal)
  const scopes = [...new Set(needs.flatMap((need) => need.scopes))]
  if (!(await credentialHolds(tx, principal, scopes)))
    throw new ToolError(ENDED, 'denied')
  const access = await getUserAccess(principal.user.id, tx)
  const now = {
    scopes: principal.scopes,
    can: (permission: Permission) => hasPermission(access, permission),
  }
  const missing = needs.map((need) => missingNeeds(need, now))
  const lost = [...new Set(missing.flatMap(({ permissions }) => permissions))]
  // Where one of several permissions is enough, and none is left.
  const none = missing.find(({ anyPermission }) => anyPermission)?.anyPermission
  if (lost.length || none)
    throw new ToolError(
      `The account's role stopped holding ${
        lost.length ? lost.join(', ') : `any of ${none!.join(', ')}`
      } while the call was running. An administrator can change that under Roles.`,
      'denied'
    )
}

/**
 * The account an agent acts as, as the archive services take it. They run
 * `authorize` in the transaction that publishes what they made, after the
 * role lock and the account's row (the order is in
 * `lib/oauth/connections.ts`).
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
 * archive reader runs it after it has locked the file's row.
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

/** What the shared archive reader reads of a source file. */
const archiveSourceSelect = {
  id: true,
  userId: true,
  name: true,
  path: true,
  mimeType: true,
  storageTarget: true,
  visibility: true,
  password: true,
} satisfies Prisma.FileSelect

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
      select: archiveSourceSelect,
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
