import {
  API_SCOPE_CATALOG,
  type ApiScope,
  isAdminScope,
} from '@/lib/integrations/bearer-routes'

import type { AgentPrincipal } from './auth'
import {
  MCP_SCOPES,
  TOOL_CATALOG,
  TOOL_NAMES,
  type ToolName,
  type ToolNeeds,
  type ToolRow,
  missingNeeds,
} from './catalog'
import { ToolError } from './tool'

/** What the consent screen and the token form call a scope. */
const scopeLabel = (scope: string) =>
  API_SCOPE_CATALOG.find((entry) => entry.scope === scope)?.label ?? scope

/** Where the account owner gives a connection a permission it lacks. */
const OWNER_GRANT =
  'The account owner can allow it in Flare under Profile, Integrations'

/**
 * How a credential is given an administration scope it lacks. Edit
 * permissions can take one away but never add one, so a connection must sign
 * in again and a named token must be replaced. A credential that holds any
 * `admin:*` scope proves administration through MCP is on, since the
 * authenticator drops them all while it is off; one that holds none cannot
 * tell, so it is told what to do if it is off.
 */
function adminGrant(principal: AgentPrincipal) {
  const grant = principal.user.agentConnection
    ? 'sign in to Flare again from your client and have the account owner tick it when asked, since an existing connection cannot be given it'
    : 'the account owner can create a new token that carries it in Flare under Profile, Integrations, since an existing token cannot be given it'
  return principal.scopes.some(isAdminScope)
    ? `To grant it, ${grant}`
    : `If administration through MCP is off, an administrator must first turn it on in Settings; then ${grant}`
}

/**
 * A call refused for missing access: a scope, a role permission, an effect's
 * needs or the moderation needs. Such a call gives back any administration
 * write it was counted for, so a refusal costs nothing. A service's own
 * `PermissionError` with 403 is given back the same way.
 */
export class AccessRefusal extends ToolError {
  constructor(message: string) {
    super(message, 'denied')
    this.name = 'AccessRefusal'
  }
}

/** Says what a refused call lacks and where to grant it. */
export function refusal(
  needs: ToolNeeds,
  principal: AgentPrincipal,
  moderating = false
): ToolError {
  const missing = missingNeeds(needs, principal)
  const parts: string[] = []
  const lacks = (scopes: readonly string[]) =>
    `this connection was not granted ${scopes
      .map((scope) => `"${scopeLabel(scope)}" (${scope})`)
      .join(' and ')}.`
  const ordinary = missing.scopes.filter((scope) => !isAdminScope(scope))
  const admin = missing.scopes.filter(isAdminScope)
  if (ordinary.length) parts.push(`${lacks(ordinary)} ${OWNER_GRANT}`)
  if (admin.length) parts.push(`${lacks(admin)} ${adminGrant(principal)}`)
  if (missing.permissions.length)
    parts.push(
      `the account's role does not hold ${missing.permissions.join(', ')}. An administrator can change that under Roles`
    )
  if (missing.anyPermission)
    parts.push(
      `the account's role holds none of ${missing.anyPermission.join(', ')}. An administrator can change that under Roles`
    )
  return new AccessRefusal(
    `Not allowed${moderating ? " on another account's content" : ''}: ${parts.join('; and ')}.`
  )
}

/**
 * The permissions this connection was not granted that would give it tools
 * its owner's role allows, or let tools it has reach other accounts' content,
 * and how it is given them. What the role itself does not allow is left out:
 * the owner cannot add it here.
 */
export function ungranted(principal: AgentPrincipal) {
  const tools = new Map<ApiScope, ToolName[]>()
  for (const name of TOOL_NAMES) {
    const row: ToolRow = TOOL_CATALOG[name]
    // One of the two ways can be open while the other lacks its scope.
    for (const needs of [row, row.moderation]) {
      const missing = needs && missingNeeds(needs, principal)
      if (!missing || missing.permissions.length || missing.anyPermission)
        continue
      for (const scope of missing.scopes)
        tools.set(scope, [...(tools.get(scope) ?? []), name])
    }
  }
  const scopes = MCP_SCOPES.filter((scope) => tools.has(scope))
  return {
    permissions: scopes.map((scope) => ({
      permission: scopeLabel(scope),
      scope,
      tools: tools.get(scope)!,
    })),
    advice: [
      scopes.some((scope) => !isAdminScope(scope)) && `${OWNER_GRANT}.`,
      scopes.some(isAdminScope) &&
        `For a permission that starts with "admin:": ${adminGrant(principal)}.`,
    ]
      .filter(Boolean)
      .join(' '),
  }
}
