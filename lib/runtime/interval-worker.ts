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
  running: boolean
  lastStartedAt: string | null
  lastFinishedAt: string | null
  lastSucceededAt: string | null
  lastFailedAt: string | null
}

const registry = new Map<
  string,
  { worker: IntervalWorker; status: IntervalWorkerStatus }
>()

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
  const existing = registry.get(key)
  if (existing) return existing.worker

  const status: IntervalWorkerStatus = {
    key,
    running: false,
    lastStartedAt: null,
    lastFinishedAt: null,
    lastSucceededAt: null,
    lastFailedAt: null,
  }
  const timeouts = new Set<NodeJS.Timeout>()
  let stopped = false
  let rerunPending = false
  let wakeTimer: NodeJS.Timeout | null = null

  const scheduleRun = (ms: number, isWake = false) => {
    if (stopped) return
    if (isWake) {
      if (status.running) return void (rerunPending = true)
      if (wakeTimer) return
    }
    const timeout = setTimeout(() => {
      timeouts.delete(timeout)
      if (wakeTimer === timeout) wakeTimer = null
      if (stopped) return
      if (status.running) return void (rerunPending = true)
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
      if (stopped || status.running) return
      if (wakeTimer) {
        clearTimeout(wakeTimer)
        timeouts.delete(wakeTimer)
        wakeTimer = null
      }
      status.running = true
      status.lastStartedAt = new Date().toISOString()
      try {
        await run(controls)
        status.lastSucceededAt = new Date().toISOString()
      } catch {
        status.lastFailedAt = new Date().toISOString()
        logger.warn(failure)
      } finally {
        status.running = false
        status.lastFinishedAt = new Date().toISOString()
        if (rerunPending && !stopped) {
          rerunPending = false
          scheduleRun(0, true)
        }
      }
    })

  const controls = { runAgainIn: (ms: number) => scheduleRun(ms) }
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
      if (registry.get(key)?.worker === worker) registry.delete(key)
    },
  }
  registry.set(key, { worker, status })
  return worker
}

/** Wakes the worker named `key` if this process runs it. */
export function wakeIntervalWorker(key: string) {
  registry.get(key)?.worker.wake()
}

/** Snapshot of interval workers registered in this process. */
export function getIntervalWorkerStatuses(): IntervalWorkerStatus[] {
  return [...registry.values()].map(({ status }) => ({ ...status }))
}
