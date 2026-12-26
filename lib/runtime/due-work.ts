import { prisma } from '@/lib/database/prisma'
import { utc } from '@/lib/database/utc'
import { loggers } from '@/lib/logger'

import { startIntervalWorker, wakeIntervalWorker } from './interval-worker'

/**
 * Asks every five seconds, in one statement, which queues have work due and
 * wakes their workers. A claim takes a transaction of about six statements, so
 * four idle queues claiming on their own cost far more. The conditions cover
 * whatever each worker claims; the workers also run by themselves once a
 * minute.
 */
export function startDueWorkCheck() {
  return startIntervalWorker({
    key: 'due-work',
    everyMs: 5_000,
    logger: loggers.startup,
    failure: 'Could not check for due background work; retrying shortly.',
    run: async () => {
      const now = utc(new Date())
      const due = await prisma.$queryRaw<{ key: string }[]>`
        SELECT 'mail' AS key WHERE EXISTS (
          SELECT 1 FROM "MailOutbox"
          WHERE (status = 'pending' AND "availableAt" <= ${now})
            OR (status = 'processing' AND "leaseUntil" <= ${now}))
        UNION ALL SELECT 'webhooks' WHERE EXISTS (
          SELECT 1 FROM "WebhookDelivery"
          WHERE (status = 'pending' AND "availableAt" <= ${now})
            OR (status = 'processing' AND "leaseUntil" <= ${now}))
        UNION ALL SELECT 'storage-deletion' WHERE EXISTS (
          SELECT 1 FROM "StorageDeletion"
          WHERE "writePending" = false AND (
            (status = 'pending' AND "availableAt" <= ${now})
            OR (status = 'processing' AND "leaseUntil" <= ${now})))
        UNION ALL SELECT 'data-exports' WHERE EXISTS (
          SELECT 1 FROM "DataExport"
          WHERE (status = 'queued' AND ("leaseUntil" IS NULL OR "leaseUntil" <= ${now}))
            OR (status = 'running' AND "leaseUntil" <= ${now}))
      `
      for (const { key } of due) wakeIntervalWorker(key)
    },
  })
}
