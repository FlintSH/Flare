import { AsyncLocalStorage } from 'node:async_hooks'

import type { AuditInput, AuditOutcome } from './types'

export interface AuditContext {
  requestId?: string
  method?: string
  route?: string
  actorId?: string | null
  actorName?: string | null
  tokenId?: string
  targetType?: string
  targetId?: string
  targetName?: string
  pending?: AuditInput[]
  /** What committed transactions changed, to be recorded with the request itself. */
  committed?: AuditInput[]
  transactionClient?: unknown
  prismaAuditDisabled?: boolean
  outcome?: AuditOutcome
  action?: string
  skipSuccess?: boolean
  /** Flare was too busy to do what was asked, so there is nothing to record. */
  overloaded?: boolean
}

export const auditContext = new AsyncLocalStorage<AuditContext>()

/** Called only after authenticating the identity, never from request parameters. */
export function setAuditActor(actor: {
  id: string
  name?: string | null
  tokenId?: string
}) {
  const context = auditContext.getStore()
  if (context) {
    context.actorId = actor.id
    context.actorName = actor.name ?? actor.id
    context.tokenId = actor.tokenId
  }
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

/** Name the request by what it turned out to ask for. */
export function setAuditAction(action: string) {
  const context = auditContext.getStore()
  if (context) context.action = action
}

/** Record this request only if it is refused or fails. */
export function skipAuditSuccess() {
  const context = auditContext.getStore()
  if (context) context.skipSuccess = true
}

/** Leave a `503` sent because Flare is too busy out of the audit log. */
export function markAuditOverload() {
  const context = auditContext.getStore()
  if (context) context.overloaded = true
}
