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
  transactionClient?: unknown
  prismaAuditDisabled?: boolean
  outcome?: AuditOutcome
  /** Writes made for a plugin: named in their entries, without its values. */
  plugin?: { id: string; name: string }
}

const globalAudit = globalThis as typeof globalThis & {
  flareAuditContext?: AsyncLocalStorage<AuditContext>
}
export const auditContext = (globalAudit.flareAuditContext ??=
  new AsyncLocalStorage<AuditContext>())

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

/**
 * Runs `work` as changes a plugin made. Their audit entries name the plugin
 * and leave out the names it chose, such as a tag's or a folder's: those are
 * the plugin's values, shown only to the person it ran for (its Activity).
 */
export function withPluginAudit<T>(
  plugin: { id: string; name: string } | undefined,
  work: () => Promise<T>,
  /**
   * The person the plugin acted for, when it runs outside their request: a
   * background hook acts for a file's owner.
   */
  actor?: { id: string; name?: string | null }
): Promise<T> {
  const context = auditContext.getStore()
  if (!plugin || (!context && !actor)) return work()
  // Awaited inside: a Prisma query runs when it is awaited, not when made.
  return auditContext.run(
    {
      ...context,
      ...(actor && { actorId: actor.id, actorName: actor.name ?? actor.id }),
      plugin,
    },
    async () => await work()
  )
}
