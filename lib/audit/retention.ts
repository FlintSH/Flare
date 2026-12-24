import { recordAudit } from '@/lib/audit'
import { prisma } from '@/lib/database/prisma'
import { createLogger } from '@/lib/logger'
import {
  type IntervalWorker,
  startIntervalWorker,
} from '@/lib/runtime/interval-worker'

const logger = createLogger('audit-retention')

// Retention is an operator setting on purpose. Anyone who can change instance
// settings could otherwise shorten it to remove evidence of their own actions.
const MAX_RETENTION_DAYS = 36_500
/** Rows one statement deletes, oldest first. */
const BATCH_SIZE = 5_000
const FIRST_RUN_DELAY_MS = 60_000
const RUN_INTERVAL_MS = 60 * 60_000

export type AuditRetentionSetting =
  { days: number; error?: undefined } | { days: null; error?: string }

/** Parse FLARE_AUDIT_RETENTION_DAYS. Unset, empty, or 0 keeps every event. */
export function auditRetentionSetting(
  value: string | undefined
): AuditRetentionSetting {
  const raw = value?.trim() ?? ''
  if (raw === '' || /^0+$/.test(raw)) return { days: null }
  const days = /^\d+$/.test(raw) ? Number(raw) : NaN
  if (!Number.isSafeInteger(days) || days > MAX_RETENTION_DAYS)
    return {
      days: null,
      error: `FLARE_AUDIT_RETENTION_DAYS must be a whole number of days from 1 to ${MAX_RETENTION_DAYS}, or 0 to keep every audit event. Audit events are kept until it is corrected.`,
    }
  return { days }
}

/**
 * Deletes audit events older than `days`, one short statement at a time, so a
 * large backlog never holds one long transaction. Processes that run together
 * skip each other's rows. A run that deletes anything records one event about
 * its own work, also when it fails part way.
 */
export async function pruneAuditEvents(days: number) {
  const cutoff = new Date(Date.now() - days * 86_400_000)
  let deleted = 0
  let complete = false
  try {
    while (!complete) {
      const removed = await prisma.$executeRaw`
        WITH expired AS MATERIALIZED (
          SELECT "id" FROM "AuditEvent"
          WHERE "createdAt" < (${cutoff}::timestamptz AT TIME ZONE 'UTC')
          ORDER BY "createdAt", "id" LIMIT ${BATCH_SIZE} FOR UPDATE SKIP LOCKED
        )
        DELETE FROM "AuditEvent" USING expired
        WHERE "AuditEvent"."id" = expired."id"
      `
      deleted += removed
      complete = removed < BATCH_SIZE
    }
  } finally {
    if (deleted > 0)
      await recordAudit({
        action: 'audit.retention.applied',
        category: 'system',
        actorId: null,
        actorName: 'System',
        details: {
          retentionDays: days,
          cutoff: cutoff.toISOString(),
          count: deleted,
          complete,
        },
      })
  }
  return { cutoff, deleted }
}

/**
 * Prune once shortly after startup and then hourly, when the operator set
 * FLARE_AUDIT_RETENTION_DAYS. Without it, nothing is scheduled.
 */
export function startAuditRetentionWorker(
  value = process.env.FLARE_AUDIT_RETENTION_DAYS
): IntervalWorker | undefined {
  const setting = auditRetentionSetting(value)
  if (setting.error) logger.error(setting.error)
  const { days } = setting
  if (days === null) return undefined

  logger.info(
    `Audit events older than ${days} days are deleted every hour (FLARE_AUDIT_RETENTION_DAYS)`
  )
  return startIntervalWorker({
    key: 'audit-retention',
    everyMs: RUN_INTERVAL_MS,
    firstRunAfterMs: FIRST_RUN_DELAY_MS,
    logger,
    failure: 'Audit retention unavailable; retrying on the next run.',
    run: async () => {
      const { cutoff, deleted } = await pruneAuditEvents(days)
      if (deleted)
        logger.info('Deleted audit events past the retention period', {
          deleted,
          cutoff: cutoff.toISOString(),
        })
    },
  })
}
