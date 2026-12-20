import { createLogger } from '@/lib/logger'
import { startIntervalWorker } from '@/lib/runtime/interval-worker'

import { claimStorageDeletions, processStorageDeletion } from './deletion'

const logger = createLogger('storage-cleanup')

/** How long a claim may take before this poll gives up on it. */
export const STORAGE_DELETION_CLAIM_DEADLINE_MS = 30_000

/** Claims survive process shutdown; expired leases are recovered on later polls. */
export function startStorageDeletionWorker() {
  return startIntervalWorker({
    key: 'storage-deletion',
    everyMs: 5_000,
    logger,
    failure: 'Storage cleanup is unavailable; retrying on the next poll.',
    run: async () => {
      // A claim given up on that commits later leaves its jobs leased to
      // nobody; their leases run out and a later poll claims them again.
      const jobs = await withDeadline(
        claimStorageDeletions(),
        STORAGE_DELETION_CLAIM_DEADLINE_MS
      )
      // Jobs run on without holding up the next poll, and past `stop()`
      // until their own deadline, so a job stuck on hung storage can't keep
      // the slots others gave back idle. The claim still counts every job
      // running anywhere against the global limit, and each gives itself up
      // when its lease would run out.
      void Promise.allSettled(jobs.map(processStorageDeletion)).then(
        (results) => {
          if (
            results.some(
              (result) => result.status === 'rejected' || !result.value
            )
          )
            logger.warn(
              'Storage cleanup is incomplete. Check StorageDeletion for blocked jobs and scheduled retries.'
            )
        }
      )
    },
  })
}

function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  work.catch(() => {})
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('Storage cleanup claim timed out')),
        ms
      )
    }),
  ]).finally(() => clearTimeout(timer))
}
