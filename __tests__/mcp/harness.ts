import { expect } from 'vitest'

import { type AuditContext, auditContext } from '@/lib/audit/context'
import type { AuthenticatedUser } from '@/lib/auth/api-auth'
import type { AgentPrincipal } from '@/lib/mcp/auth'
import {
  TOOL_CATALOG,
  type ToolName,
  type ToolRow,
  needsMet,
} from '@/lib/mcp/catalog'
import {
  type ToolContext,
  type ToolDefinition,
  ToolError,
} from '@/lib/mcp/tool'
import { hasPermission } from '@/lib/permissions/catalog'

export const ORIGIN = 'https://flare.test'

export type Grant = {
  scopes: readonly string[]
  permissions: readonly string[]
}

/** An account's named token, as the route would authenticate it. */
export function principalFor(
  { scopes, permissions }: Grant,
  overrides: Partial<AuthenticatedUser> = {},
  credentialKey = 'token:t1'
): AgentPrincipal {
  const user: AuthenticatedUser = {
    id: 'owner',
    storageUsed: 0,
    urlId: 'alex',
    vanityId: null,
    permissions: [...permissions],
    roles: [],
    randomizeFileUrls: false,
    credential: 'token',
    apiToken: { id: 't1', scopes: [...scopes, 'mcp'], profileId: null },
    ...overrides,
  }
  return {
    user,
    name: 'Alex',
    scopes,
    credentialKey,
    can: (permission) => hasPermission(user, permission),
  }
}

/** What a tool is handed for one call, with the catalog's own effect rule. */
export function contextFor(
  name: ToolName,
  principal: AgentPrincipal,
  overrides: Partial<ToolContext> = {}
): ToolContext {
  const allows = (effect: string) => {
    const needs = (TOOL_CATALOG[name] as ToolRow).effects?.[effect]
    if (!needs) throw new Error(`${name} has no effect called ${effect}`)
    return needsMet(needs, principal)
  }
  return {
    principal,
    request: new Request(`${ORIGIN}/api/mcp`, { method: 'POST' }),
    origin: ORIGIN,
    moderating: null,
    mayModerate: false,
    requireModeration: () => {},
    allows,
    requireEffect(effect) {
      if (!allows(effect))
        throw new ToolError(`Not allowed: ${effect}`, 'denied')
    },
    ...overrides,
  }
}

/** One of `tools` by name, with its schemas as any tool has them. */
export const toolNamed = (tools: readonly unknown[], name: string) => {
  const tool = (tools as ToolDefinition[]).find((each) => each.name === name)
  if (!tool) throw new Error(`No tool called ${name}`)
  return tool
}

/**
 * Calls a tool the way the server does: arguments through its input schema,
 * inside a request's audit context. The answer must be exactly what the
 * output schema describes, with nothing left over.
 */
export async function callTool(
  tool: ToolDefinition,
  args: unknown,
  context: ToolContext
) {
  const audit: AuditContext = auditContext.getStore() ?? {}
  const { structured, blocks } = await auditContext.run(audit, () =>
    tool.run(tool.input.parse(args), context)
  )
  expect(tool.output.parse(structured)).toEqual(structured)
  return {
    structured: structured as Record<string, never>,
    blocks,
    audit,
    user: context.principal.user,
  }
}

/**
 * Calls `tools` by name, for the account `user` describes. Without a grant the
 * credential holds what the tool's row asks for and no more.
 */
export const callerOf =
  (tools: readonly unknown[], user?: Partial<AuthenticatedUser>) =>
  (name: ToolName, args: unknown, grant: Partial<Grant> = {}) => {
    const { scopes, permissions }: ToolRow = TOOL_CATALOG[name]
    return callTool(
      toolNamed(tools, name),
      args,
      contextFor(name, principalFor({ scopes, permissions, ...grant }, user))
    )
  }

/** The refusal a call ends in, which must be one worded for the agent. */
export async function refused(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (thrown: unknown) => thrown
  )
  expect(error).toBeInstanceOf(ToolError)
  return error as ToolError
}
