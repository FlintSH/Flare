import type { Prisma } from '@prisma/client'

import type { ArchiveActor } from '@/lib/archives/http'
import type { SharedArchiveAccess } from '@/lib/archives/sharing'
import { readConfig } from '@/lib/config'
import { prisma } from '@/lib/database/prisma'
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
 * may still use `scopes` over MCP: the token or connection is live (a
 * connection with an administration scope lasts 30 days) and holds every one
 * of them, and the server is still on, with administration on as well when
 * one of them is an `admin:*` scope.
 *
 * It is asked in the transaction that makes an agent's work take effect, and
 * the answer cannot go stale before that transaction ends. For an agent that
 * signed in, the connection's row is held from here to the commit. A named
 * token's row must be held already: an upload takes it itself, and
 * `archiveActor` takes it for the archive services. Ending or editing the
 * credential therefore either finished before this read, and is seen by it,
 * or waits for the commit. Nothing is published after a credential's end has
 * committed.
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
 * The account an agent acts as, as the archive services take it: the
 * principal, the session version the account is on as the call starts, and
 * the last check on the credential.
 *
 * The services read access again under the account's locks, in the
 * transaction that publishes what they made and when a slow read is
 * rechecked. There they refuse if the account was signed out everywhere
 * meanwhile, as they do for the browser, and run this check: the credential
 * must still hold the scopes of `tool`. Its row is taken after the role lock
 * and the account's row, which the services hold by then, the order uploads
 * take it in (see `lib/oauth/connections.ts`).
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
 * The last check on a moderator's read of another account's archive, for
 * `SharedArchiveAccess.authorize`: what a call in moderator mode needs of
 * `tool`, read through `tx` as it is now. The credential is live and holds
 * the moderation scopes (which count only while MCP and administration
 * through it are on), and the role still holds the moderation permission.
 * The archive reader runs it in its locked recheck, after the file's row;
 * a named token's row is taken here, as `archiveActor` takes it.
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
 * A moderator's standing to read an archive of `accountId`, for `read_file`
 * and for the moderator's archive-entry links, as the archive reader takes
 * it for anyone who is not the owner: the moderator's own
 * account and session version, so every recheck reads the moderator's role
 * (`content.read`), the file and the credential (`moderatorCheck`) as they
 * are then, and never the owner's.
 * No password stands in for it. Null when the account has no such file.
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
