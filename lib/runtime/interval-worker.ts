import { auditContext } from '@/lib/audit/context'
import type { Logger } from '@/lib/logger'

export interface IntervalWorker {
  /** Clears the worker's timers. A run already in progress finishes. */
  stop(): void
  /** Runs it now rather than at the next interval, or right after a run in progress finishes. */
  wake(): void
}

export interface IntervalWorkerOptions {
  /** Names the worker in this process. Starting a running key returns that worker. */
  key: string
  everyMs: number
  /** Delay before the first run. Without it, the first run waits one interval. */
  firstRunAfterMs?: number
  /** `runAgainIn(ms)` adds one extra run, for example to continue a backlog sooner. */
  run: (worker: { runAgainIn(ms: number): void }) => Promise<void> | void
  logger: Pick<Logger, 'warn'>
  /**
   * Logged when a run fails, without the error: database, storage and SMTP
   * errors can contain query parameters, credentials or message payloads.
   */
  failure: string
}

export interface IntervalWorkerStatus {
  key: string
  everyMs: number
  running: boolean
  lastStartedAt: string | null
  lastFinishedAt: string | null
  lastSucceededAt: string | null
  lastFailedAt: string | null
  runs: number
  failures: number
}

// One registry per process, shared by every route bundle that loads this module.
const registryKey = Symbol.for('flare.runtime.interval-workers')
const statusKey = Symbol.for('flare.runtime.interval-worker-status')
const processState = globalThis as typeof globalThis & {
  [key: symbol]: unknown
}
const workers = (processState[registryKey] ??= new Map()) as Map<
  string,
  IntervalWorker
>
const workerStatuses = (processState[statusKey] ??= new Map()) as Map<
  string,
  IntervalWorkerStatus
>

/**
 * Calls `run` every `everyMs` until stopped. Runs never overlap: a run that
 * comes due while the previous one is still going is skipped. A failed run is
 * logged and the next one goes ahead. The timers never keep the process alive.
 */
export function startIntervalWorker({
  key,
  everyMs,
  firstRunAfterMs,
  run,
  logger,
  failure,
}: IntervalWorkerOptions): IntervalWorker {
  const running = workers.get(key)
  if (running) return running

  const status: IntervalWorkerStatus = {
    key,
    everyMs,
    running: false,
    lastStartedAt: null,
    lastFinishedAt: null,
    lastSucceededAt: null,
    lastFailedAt: null,
    runs: 0,
    failures: 0,
  }
  workerStatuses.set(key, status)

  const timeouts = new Set<NodeJS.Timeout>()
  let busy = false
  let stopped = false
  let rerunPending = false
  let wakeTimer: NodeJS.Timeout | null = null

  const scheduleRun = (ms: number, isWake = false) => {
    if (stopped) return
    if (isWake) {
      if (busy) {
        rerunPending = true
        return
      }
      if (wakeTimer) return
    }
    const timeout = setTimeout(() => {
      timeouts.delete(timeout)
      if (wakeTimer === timeout) wakeTimer = null
      if (stopped) return
      if (busy) {
        rerunPending = true
        return
      }
      void tick()
    }, ms)
    timeout.unref()
    timeouts.add(timeout)
    if (isWake) wakeTimer = timeout
  }

  const tick = () =>
    // Timers inherit the async context of whoever started them, such as a
    // request, so each run starts a fresh one attributed to System.
    auditContext.run({ actorId: null, actorName: 'System' }, async () => {
      if (stopped || busy) return
      if (wakeTimer) {
        clearTimeout(wakeTimer)
        timeouts.delete(wakeTimer)
        wakeTimer = null
      }
      busy = true
      status.running = true
      status.lastStartedAt = new Date().toISOString()
      status.runs++
      try {
        await run(controls)
        status.lastSucceededAt = new Date().toISOString()
      } catch {
        status.failures++
        status.lastFailedAt = new Date().toISOString()
        logger.warn(failure)
      } finally {
        busy = false
        status.running = false
        status.lastFinishedAt = new Date().toISOString()
        if (rerunPending && !stopped) {
          rerunPending = false
          scheduleRun(0, true)
        }
      }
    })

  const controls = {
    runAgainIn(ms: number) {
      scheduleRun(ms, false)
    },
  }

  const interval = setInterval(tick, everyMs)
  interval.unref()
  if (firstRunAfterMs !== undefined) controls.runAgainIn(firstRunAfterMs)

  const worker: IntervalWorker = {
    wake: () => scheduleRun(0, true),
    stop() {
      stopped = true
      rerunPending = false
      wakeTimer = null
      clearInterval(interval)
      for (const timeout of timeouts) clearTimeout(timeout)
      timeouts.clear()
      if (workers.get(key) === worker) {
        workers.delete(key)
        workerStatuses.delete(key)
      }
    },
  }
  workers.set(key, worker)
  return worker
}

/** Wakes the worker named `key` if this process runs it. */
export function wakeIntervalWorker(key: string) {
  workers.get(key)?.wake()
}

/** Snapshot of interval workers registered in this process. */
export function getIntervalWorkerStatuses(): IntervalWorkerStatus[] {
  return [...workerStatuses.values()].map((status) => ({ ...status }))
}
