import { AsyncLocalStorage } from 'node:async_hooks'

import type { AuditInput, AuditOutcome, AuditVia } from './types'

export interface AuditContext {
  requestId?: string
  method?: string
  route?: string
  actorId?: string | null
  actorName?: string | null
  tokenId?: string
  /** `mcp` for a request to the MCP server, so everything it does says so. */
  via?: AuditVia
  /** The agent behind it, by the name of its connection or token. */
  agent?: string
  /** The MCP tool it called, or the one its transfer URL came from. */
  tool?: string
  targetType?: string
  targetId?: string
  targetName?: string
  pending?: AuditInput[]
  transactionClient?: unknown
  prismaAuditDisabled?: boolean
  outcome?: AuditOutcome
  /** The request turned out to be one step of something recorded later. */
  skipSuccess?: boolean
  /** Capacity load-shedding: never fall back to synchronous per-request DB inserts. */
  deferOverload?: boolean
}

const globalAudit = globalThis as typeof globalThis & {
  flareAuditContext?: AsyncLocalStorage<AuditContext>
}
export const auditContext = (globalAudit.flareAuditContext ??=
  new AsyncLocalStorage<AuditContext>())

/**
 * Called only after authenticating the identity, never from request
 * parameters. What names the credential again without its agent, such as a
 * share page's reader, leaves the agent as it was.
 */
export function setAuditActor(actor: {
  id: string
  name?: string | null
  tokenId?: string
  /** The agent acting for the account, when the MCP server authenticated one. */
  agent?: string
}) {
  const context = auditContext.getStore()
  if (context) {
    const same =
      actor.tokenId !== undefined && actor.tokenId === context.tokenId
    context.actorId = actor.id
    context.actorName = actor.name ?? actor.id
    context.tokenId = actor.tokenId
    context.agent = actor.agent ?? (same ? context.agent : undefined)
  }
}

/** The MCP tool the request is for, once it is known. */
export function setAuditTool(tool: string) {
  const context = auditContext.getStore()
  if (context) context.tool = tool
}

export function setAuditTarget(target: {
  type: string
  id?: string
  name?: string
}) {
  const context = auditContext.getStore()
  if (context) {
    context.targetType = target.type
    context.targetId = target.id
    context.targetName = target.name
  }
}

/** Preserve a security denial even when the HTTP response deliberately masks it as 404. */
export function setAuditOutcome(outcome: AuditOutcome) {
  const context = auditContext.getStore()
  if (context) context.outcome = outcome
}

/**
 * Leave a successful request out of the log: one step of something that is
 * recorded when it finishes. A refusal or failure is still recorded.
 */
export function skipAuditSuccess() {
  const context = auditContext.getStore()
  if (context) context.skipSuccess = true
}

/** Mark a capacity-shed response so overload never floods PostgreSQL with synchronous inserts. */
export function markAuditOverload() {
  const context = auditContext.getStore()
  if (context) context.deferOverload = true
}
