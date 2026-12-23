import { setAuditOutcome, setAuditTool } from '@/lib/audit'
import { type RouteContract, routes } from '@/lib/http/route'

import { type AgentPrincipal, credentialPrincipal } from './auth'
import { type ToolName, moderationAllowed, toolAllowed } from './catalog'
import { mcpEnabled, mcpNotFound } from './settings'
import type { TransferMode, findTransfer } from './transfer'

export type Transfer = NonNullable<Awaited<ReturnType<typeof findTransfer>>>

/** A transfer URL carries its own secret, which no cache or referrer may keep. */
export const TRANSFER_HEADERS = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
}

/**
 * Transfer URLs are made for curl, so they stay closed to pages on other
 * sites: the default CORS kind opens only the routes named tokens call, and
 * these are not among them. What they do is recorded as an agent's.
 */
export function transferRoutes(
  template: string,
  contract: Partial<RouteContract> & { audit: RouteContract['audit'] }
) {
  return routes(template, {
    failure: { message: 'The transfer could not be completed.' },
    headers: TRANSFER_HEADERS,
    ...contract,
    audit: { category: 'mcp', via: 'mcp', ...contract.audit },
  })
}

/**
 * The one answer for a URL that cannot be used, whatever the reason: unknown,
 * expired, of the other kind, or made for a credential that may no longer use
 * it. It is also what the MCP endpoint answers while the server is off.
 */
export function notFound(): Response {
  const response = mcpNotFound()
  response.headers.set('Referrer-Policy', 'no-referrer')
  return response
}

/** The same answer, recorded as the refusal it is. */
export function refused(): Response {
  setAuditOutcome('denied')
  return notFound()
}

/**
 * Who a transfer was made for, if they may still use the tool it came from
 * in the mode the row records: as the owner (`toolAllowed`), or as a
 * moderator (`moderationAllowed`: the `admin:content` scope, which counts
 * only while administration through MCP is on, and the role's `content.*`
 * permission). One mode's standing never passes the other's recheck.
 * Everything is read from the row and the database as they are now: the
 * request carries no credential and none is looked for.
 */
export async function holder(
  transfer: Transfer,
  tool: ToolName,
  mode: TransferMode = { as: 'owner' }
): Promise<AgentPrincipal | null> {
  setAuditTool(tool)
  const principal = await credentialPrincipal(transfer.credential)
  const allowed = mode.as === 'owner' ? toolAllowed : moderationAllowed
  return principal &&
    principal.user.id === transfer.userId &&
    allowed(tool, principal)
    ? principal
    : null
}

/**
 * While the server is off nothing is here and nothing is recorded, as at the
 * endpoint. `gone` answers it, for a route whose sender reads lines of text.
 */
export function whileOn<Context>(
  handler: (request: Request, context: Context) => Promise<Response>,
  gone: (request: Request) => Response = notFound
) {
  return async (request: Request, context: Context) =>
    (await mcpEnabled()) ? handler(request, context) : gone(request)
}
