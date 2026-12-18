/**
 * Formal model of `lib/runtime/interval-worker.ts` (`startIntervalWorker`,
 * `wake`, `runAgainIn`, `stop`).
 *
 * Verifies the fixed implementation:
 * - Mutual exclusion (`activeRuns <= 1`) across periodic ticks, wakes, and
 *   `runAgainIn` timers.
 * - Stop safety: no new run starts after `stop()`, and all timers and pending
 *   reruns are cleared.
 * - Wakeup liveness (`wakeupNotLost`): work enqueued with `wake()` or backlog
 *   continuation via `runAgainIn(0)` while busy is never dropped; once the
 *   current run completes, `rerunPending` schedules a follow-up run without
 *   waiting for a periodic interval (unless `stop()` is called).
 */

let busy = false
let stopped = false
let activeRuns = 0
let runsStartedAfterStop = 0

let rerunPending = false
let hasWakeTimer = false
let otherTimers = 0

// Work waiting in the queue that has not yet been picked up by a run.
let queuedWork = false
// Bound total enqueues so the state space is finite and small.
let enqueuesLeft = 2
// Bound backlog `runAgainIn(0)` calls from inside `run()`.
let backlogRequested = false

function beginRun() {
  if (stopped) {
    runsStartedAfterStop += 1
    return
  }
  if (hasWakeTimer) {
    hasWakeTimer = false
  }
  busy = true
  activeRuns += 1
  if (queuedWork) {
    queuedWork = false
  }
}

function scheduleWake() {
  if (stopped) return
  if (busy) {
    rerunPending = true
    return
  }
  if (hasWakeTimer) return
  hasWakeTimer = true
}

/** A periodic interval tick fires while the worker is not stopped. */
export const intervalTick = () => {
  if (stopped) return
  if (busy) return
  beginRun()
}

/** A caller enqueues work and immediately calls `worker.wake()`. */
export const enqueueAndWake = () => {
  if (stopped || enqueuesLeft === 0 || queuedWork) return
  enqueuesLeft -= 1
  queuedWork = true
  scheduleWake()
}

/** Inside an active run, `run()` discovers backlog work and calls `runAgainIn(0)`. */
export const requestBacklogRun = () => {
  if (!busy || stopped || backlogRequested || queuedWork || enqueuesLeft === 0)
    return
  enqueuesLeft -= 1
  queuedWork = true
  backlogRequested = true
  if (otherTimers < 2) {
    otherTimers += 1
  }
}

/**
 * The coalesced wake timer fires.
 * @fair
 */
export const fireWakeTimer = () => {
  if (!hasWakeTimer) return
  hasWakeTimer = false
  if (stopped) return
  if (busy) {
    rerunPending = true
    return
  }
  beginRun()
}

/**
 * A timer scheduled by `controls.runAgainIn(...)` fires.
 * @fair
 */
export const fireOtherTimer = () => {
  if (otherTimers === 0) return
  otherTimers -= 1
  if (stopped) return
  if (busy) {
    rerunPending = true
    return
  }
  beginRun()
}

/**
 * An in-flight run completes (`finally` block).
 * @fair
 */
export const finishRun = () => {
  if (!busy) return
  busy = false
  activeRuns -= 1
  if (rerunPending && !stopped) {
    rerunPending = false
    scheduleWake()
  }
}

/** `worker.stop()` clears all timers and pending reruns; an in-flight run finishes naturally. */
export const stopWorker = () => {
  if (stopped) return
  stopped = true
  rerunPending = false
  hasWakeTimer = false
  otherTimers = 0
}

/** Clean termination once the worker is stopped and no run is in flight. */
export const terminateStopped = () => {
  if (!stopped || busy) return
  process.exit()
}

/** Safety: runs never overlap. */
export const mutualExclusion = () =>
  activeRuns <= 1 && (busy ? activeRuns === 1 : activeRuns === 0)

/** Safety: no run ever starts after `stop()`. */
export const noRunsAfterStop = () => runsStartedAfterStop === 0

/** Safety: stopped worker holds no scheduled timers or pending reruns. */
export const noTimersAfterStop = () =>
  !stopped || (!hasWakeTimer && otherTimers === 0 && !rerunPending)

/** Target predicate: work has been picked up or the worker was stopped. */
const workProcessedOrStopped = () => !queuedWork || stopped

/**
 * Liveness: any work enqueued with `wake()` or `runAgainIn(0)` is eventually
 * processed without relying on a periodic interval (unless stopped).
 * @leadsTo workProcessedOrStopped
 */
export const wakeupNotLost = () => queuedWork && !stopped
