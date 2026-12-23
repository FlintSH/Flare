import type { Prisma } from '@prisma/client'

import { recordAudit } from '@/lib/audit'
import { lockRoleChangesShared } from '@/lib/database/locks'

import { clearQueue, queueExistingFiles } from './visual/indexer'

/** A caller's last access check, run in the transaction that saves. */
type Check = (tx: Prisma.TransactionClient) => Promise<void>

const audited = (action: string, count: number) =>
  recordAudit({
    category: 'settings',
    action,
    targetType: 'setting',
    targetName: 'Search indexing',
    details: { count },
  })

/** Queues every existing file that search hasn't read yet. Answers how many. */
export async function indexExistingFiles(check?: Check) {
  const queued = await queueExistingFiles(check)
  await audited('search_index.queued', queued)
  return queued
}

/** Takes every waiting file off the queue. Answers how many. */
export async function pauseIndexing(check?: Check) {
  const cleared = await clearQueue(
    check &&
      (async (tx) => {
        // Kept to the commit, so nothing the check reads changes before it.
        // Queueing holds the settings lock, which role changes wait for too.
        await lockRoleChangesShared(tx)
        await check(tx)
      })
  )
  await audited('search_index.cleared', cleared)
  return cleared
}
