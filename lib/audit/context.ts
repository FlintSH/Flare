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
