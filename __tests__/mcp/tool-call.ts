import { expect } from 'vitest'

import { type AuditContext, auditContext } from '@/lib/audit/context'
import type { AuthenticatedUser } from '@/lib/auth/api-auth'
import { refusal } from '@/lib/mcp/access'
import type { AgentPrincipal } from '@/lib/mcp/auth'
import {
  TOOL_CATALOG,
  type ToolName,
  type ToolNeeds,
  type ToolRow,
  needsMet,
} from '@/lib/mcp/catalog'
import {
  type ToolContext,
  type ToolDefinition,
  ToolError,
} from '@/lib/mcp/tool'
import { type Permission, hasPermission } from '@/lib/permissions/catalog'

export const ORIGIN = 'https://flare.test'

/** Who makes a call. What is left out is what the tool's own row asks for. */
export type Caller = {
  scopes?: readonly string[]
  permissions?: readonly Permission[]
  /** The credential, when a tool looks at it. */
  signedIn?: Pick<AuthenticatedUser, 'apiToken' | 'agentConnection'>
  /** The `account` argument, which makes the call a moderator's. */
  account?: string
  origin?: string
  /** The last access check, in the transaction that saves. */
  recheck?: ToolContext['recheck']
}

export function contextFor(name: ToolName, caller: Caller = {}): ToolContext {
  const row: ToolRow = TOOL_CATALOG[name]
  const moderating = caller.account ?? null
  const needs = (moderating !== null && row.moderation) || row
  const user: AuthenticatedUser = {
    id: 'owner',
    storageUsed: 0,
    urlId: 'alex',
    vanityId: null,
    permissions: [
      ...(caller.permissions ?? [
        ...needs.permissions,
        ...(needs.anyPermission ?? []),
      ]),
    ],
    roles: [],
    randomizeFileUrls: false,
    credential: 'token',
    ...caller.signedIn,
  }
  const principal: AgentPrincipal = {
    user,
    name: 'Alex',
    scopes: caller.scopes ?? needs.scopes,
    credentialKey: 'token:t1',
    can: (permission) => hasPermission(user, permission),
  }
  const effect = (effectName: string): ToolNeeds => {
    const found = row.effects?.[effectName]
    if (!found || moderating !== null)
      throw new Error(`${name} has no effect called ${effectName} here`)
    return found
  }
  const mayModerate = Boolean(
    row.moderation && needsMet(row.moderation, principal)
  )
  return {
    principal,
    request: new Request(`${ORIGIN}/api/mcp`, { method: 'POST' }),
    origin: caller.origin ?? ORIGIN,
    moderating,
    mayModerate,
    requireModeration() {
      if (!mayModerate) throw refusal(row.moderation!, principal, true)
    },
    allows: (effectName) => needsMet(effect(effectName), principal),
    requireEffect(effectName) {
      if (!needsMet(effect(effectName), principal))
        throw refusal(effect(effectName), principal)
    },
    recheck: caller.recheck ?? (async () => {}),
  }
}

/**
 * One call as the server makes it: the arguments through the tool's schema,
 * inside the audit context of a request. The answer must hold nothing its
 * output schema doesn't describe. `sent` is all of it that an agent reads.
 */
export async function callTool(
  tools: readonly unknown[],
  name: ToolName,
  args: unknown,
  caller?: Caller
) {
  const tool = (tools as ToolDefinition[]).find(
    (candidate) => candidate.name === name
  )!
  const audit: AuditContext = {}
  const { structured, blocks } = await auditContext.run(audit, async () =>
    tool.run(tool.input.parse(args), contextFor(name, caller))
  )
  expect(tool.output.parse(structured)).toEqual(structured)
  return {
    structured: structured as Record<string, never>,
    sent: JSON.stringify([structured, blocks]),
    audit,
  }
}

/** The words of a refusal, which a tool gives as a `ToolError`. */
export async function refused(
  call: Promise<unknown>,
  outcome: ToolError['outcome'] = 'failure'
): Promise<string> {
  const error = await call.then(
    () => {
      throw new Error('The call was not refused')
    },
    (reason: unknown) => reason
  )
  expect(error).toBeInstanceOf(ToolError)
  expect((error as ToolError).outcome).toBe(outcome)
  return (error as ToolError).message
}
