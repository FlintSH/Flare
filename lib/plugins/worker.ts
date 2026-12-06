import { loggers } from '@/lib/logger'
import { startIntervalWorker } from '@/lib/runtime/interval-worker'

import { pruneRuns } from './service'

/** Prunes plugin Activity: finished runs older than 14 days or past each plugin's last 500. */
export function startPluginActivityWorker() {
  return startIntervalWorker({
    key: 'plugins.activity',
    everyMs: 60 * 60_000,
    firstRunAfterMs: 5 * 60_000,
    run: pruneRuns,
    logger: loggers.plugins,
    failure: 'Could not prune plugin activity',
  })
}
