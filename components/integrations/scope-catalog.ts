import { API_SCOPE_CATALOG, MCP_SCOPE } from '@/lib/integrations/bearer-routes'
import { scopeAvailable } from '@/lib/mcp/catalog'
import { ADMIN_CONNECTION_DAYS } from '@/lib/oauth/constants'
import type { Permission } from '@/lib/permissions/catalog'

export type ScopeEntry = (typeof API_SCOPE_CATALOG)[number]

/** What a picker's choices are for: the rules on how long they last differ. */
export type ScopeCredential = 'token' | 'connection'

/**
 * The line under the Administration group. A token's limit is told beside
 * its expiry, where it applies; a connection has no expiry to choose.
 */
export const ADMINISTRATION_NOTE: Record<ScopeCredential, string> = {
  token: 'These let the agent act on other accounts and the instance itself.',
  connection: `These let the agent act on other accounts and the instance itself, and a connection that holds one ends after ${ADMIN_CONNECTION_DAYS} days.`,
}

/** Why a scope the connection does not hold cannot be ticked in Edit permissions. */
export const SIGN_IN_ONLY_REASON = 'Connect the agent again to grant this.'

/**
 * The scopes a token can hold besides Agent access, for an account that
 * `can`. `administration` says whether administration through MCP is on.
 */
export function offeredScopes(
  can: (permission: Permission) => boolean,
  mcp: boolean,
  administration: boolean
): ScopeEntry[] {
  return API_SCOPE_CATALOG.filter(
    ({ scope }) =>
      scope !== MCP_SCOPE && scopeAvailable(scope, can, mcp, administration)
  )
}
