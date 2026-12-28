import { createLogger } from '@/lib/logger'
import { CLEANUP_BATCH_LIMIT, cleanUpSignIn } from '@/lib/oauth/cleanup'
import { startIntervalWorker } from '@/lib/runtime/interval-worker'

import { deleteExpiredTransfers } from './transfer'

const logger = createLogger('mcp-transfers')

const BACKLOG_RETRY_MS = 1000

/**
 * Removes transfer URLs that have expired. Making a new URL already clears
 * its credential's expired ones; this covers credentials that never come back.
 * The same run removes what agent sign-in leaves behind: expired codes,
 * registrations nobody used, expired token pairs and ended connections.
 */
export function startTransferCleanupWorker() {
  return startIntervalWorker({
    key: 'mcp-transfer-cleanup',
    everyMs: 15 * 60_000,
    logger,
    failure: 'Transfer URL cleanup unavailable; retrying on the next run.',
    run: async (worker) => {
      const transfers = await deleteExpiredTransfers()
      let signIn = { codes: 0, clients: 0, pairs: 0, connections: 0 }
      try {
        signIn = await cleanUpSignIn()
      } catch {
        // Said on its own, and without the error, which can hold a query.
        logger.warn(
          'Agent sign-in cleanup unavailable; retrying on the next run.'
        )
      }
      if (
        transfers >= CLEANUP_BATCH_LIMIT ||
        signIn.codes >= CLEANUP_BATCH_LIMIT ||
        signIn.clients >= CLEANUP_BATCH_LIMIT ||
        signIn.pairs >= CLEANUP_BATCH_LIMIT ||
        signIn.connections >= CLEANUP_BATCH_LIMIT
      )
        worker.runAgainIn(BACKLOG_RETRY_MS)
    },
  })
}
