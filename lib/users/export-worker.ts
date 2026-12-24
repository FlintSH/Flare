import { createLogger } from '@/lib/logger'
import { startIntervalWorker } from '@/lib/runtime/interval-worker'
import { StorageSettingsError, getStorageProvider } from '@/lib/storage'

import { removeAbandonedSpools } from './export-archive'
import {
  EXPORT_WORKER,
  WRITE_DEADLINE_MS,
  claimExport,
  expireExports,
  failNextExport,
  runExport,
  withDeadline,
} from './export-jobs'

const logger = createLogger('data-exports')

export const EXPORT_EXPIRY_WORKER = 'data-export-expiry'

/**
 * Prepares data exports one at a time in each process. Starting an export
 * wakes it at once; otherwise it looks every five seconds. Expiry runs on a
 * worker of its own, so a long export never holds up deleting old ZIPs.
 */
export function startDataExportWorker() {
  const expiry = startDataExportExpiryWorker()
  void removeAbandonedSpools()
  let settingsMisses = 0
  const exports = startIntervalWorker({
    key: EXPORT_WORKER,
    everyMs: 5_000,
    firstRunAfterMs: 1_000,
    logger,
    failure: 'Data exports are unavailable; retrying on the next poll.',
    run: async (worker) => {
      // Nothing before the run's own watchdog may hold the worker: a claim
      // given up on that commits later runs out like any other, and the
      // export is taken over.
      const storage = await withDeadline(
        getStorageProvider(),
        WRITE_DEADLINE_MS
      ).catch(async (error) => {
        // Only settings that can't be used cost a try; a database blip
        // reading them is retried on the next poll at no cost.
        if (error instanceof StorageSettingsError)
          await withDeadline(failNextExport(), WRITE_DEADLINE_MS).catch(
            () => {}
          )
        // The card only says it's getting ready; the log says why.
        else if (++settingsMisses % 12 === 0)
          logger.warn('Data exports are waiting: storage settings unreadable', {
            polls: settingsMisses,
          })
        throw error
      })
      settingsMisses = 0
      const claimed = await withDeadline(
        claimExport(storage),
        WRITE_DEADLINE_MS
      )
      if (!claimed) return
      await runExport(claimed, storage)
      // Another may be waiting.
      worker.runAgainIn(0)
    },
  })
  return {
    wake: exports.wake,
    stop() {
      exports.stop()
      expiry.stop()
    },
  }
}

/**
 * Removes exports past their lifetime and queues their ZIPs for deletion,
 * every minute, even while a long export is being prepared.
 */
function startDataExportExpiryWorker() {
  return startIntervalWorker({
    key: EXPORT_EXPIRY_WORKER,
    everyMs: 60_000,
    firstRunAfterMs: 5_000,
    logger,
    failure: 'Expired data exports could not be removed; retrying later.',
    run: async (worker) => {
      // A full batch means more may be due.
      // A query that never answers can't stop later checks.
      if ((await withDeadline(expireExports(), WRITE_DEADLINE_MS)) === 50)
        worker.runAgainIn(0)
    },
  })
}
