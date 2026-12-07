import { loggers } from '@/lib/logger'
import { startIntervalWorker } from '@/lib/runtime/interval-worker'

import { claimRuns, executeRun, sweepQueue } from './background'
import { freeSlots } from './host'
import { ACTIONS, BACKGROUND } from './limits'
import { pruneRuns } from './service'
import { pluginsOn } from './switch'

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

const SWEEP_MS = 30_000

/**
 * How many due runs this process can take when `running` of its own are
 * going: as many as it has free slots, less the one kept for actions, which
 * share the background host.
 */
export function claimable(running: number) {
  return Math.min(
    BACKGROUND.slots - ACTIONS.kept - running,
    freeSlots('background') - ACTIONS.kept
  )
}

/**
 * Runs background hooks: every 2 seconds this process takes as many due
 * runs as it has free slots, always leaving one for actions. Runs go on
 * while the next poll starts, so a slow one never holds up the others.
 */
export function startPluginRunWorker() {
  let running = 0
  let sweptAt = 0
  return startIntervalWorker({
    key: 'plugins.runs',
    everyMs: 2_000,
    firstRunAfterMs: 10_000,
    logger: loggers.plugins,
    failure: 'Could not run plugin background runs; trying again shortly',
    run: async () => {
      if (!pluginsOn()) return
      if (sweptAt <= Date.now()) {
        sweptAt = Date.now() + SWEEP_MS
        await sweepQueue()
      }
      const runs = await claimRuns(claimable(running))
      for (const run of runs) {
        running++
        void executeRun(run)
          .catch((error: unknown) =>
            // Its lease runs out and another poll takes it over.
            loggers.plugins.warn('A plugin background run stopped', {
              run: run.id,
              error: error instanceof Error ? error.message : String(error),
            })
          )
          .finally(() => {
            running--
          })
      }
    },
  })
}
