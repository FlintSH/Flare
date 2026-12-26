import { createLogger } from '@/lib/logger'
import { startIntervalWorker } from '@/lib/runtime/interval-worker'

import { claimStorageDeletions, processStorageDeletion } from './deletion'

const logger = createLogger('storage-cleanup')

/** Claims survive process shutdown; expired leases are recovered on later polls. */
export function startStorageDeletionWorker() {
  return startIntervalWorker({
    key: 'storage-deletion',
    everyMs: 60_000,
    firstRunAfterMs: 5_000,
    logger,
    failure: 'Storage cleanup is unavailable; retrying on the next poll.',
    run: async (worker) => {
      const jobs = await claimStorageDeletions()
      // Not awaited: a job stuck on hung storage must not hold up the next poll.
      void Promise.allSettled(jobs.map(processStorageDeletion)).then(
        (results) => {
          // Only progress earns another round at once: failing storage would
          // otherwise be tried, and audited, without a pause.
          if (
            results.some(
              (result) => result.status === 'fulfilled' && result.value
            )
          )
            worker.runAgainIn(0)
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
