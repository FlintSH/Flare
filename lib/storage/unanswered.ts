// File system calls this process stopped waiting on that the volume hasn't
// answered yet. Each still holds one of Node's file system threads (four by
// default), so work that would add another on a hung volume checks first.
const key = Symbol.for('flare.storage.local-abandoned-writes')
const processState = globalThis as typeof globalThis & {
  [key]?: { count: number }
}
const abandoned = (processState[key] ??= { count: 0 })
const settledKey = Symbol.for('flare.storage.local-abandoned-settled')
const waiters = ((processState as Record<symbol, unknown>)[settledKey] ??=
  new Set<() => void>()) as Set<() => void>

/** The volume still owes an answer to a call given up on. */
export class VolumeNotAnswering extends Error {
  readonly code = 'EVOLUMEBUSY'
  constructor() {
    super('The storage volume has not answered an earlier request')
    this.name = 'VolumeNotAnswering'
  }
}

/** How long work waits for given-up calls to settle before refusing. */
export const UNANSWERED_GRACE_MS = 2_000

/**
 * Fails unless every call given up on settles within the grace period: an
 * ordinary cancel settles in moments, a volume that stopped answering
 * doesn't, and adding to it would only tie up another thread.
 */
export async function ensureLocalCallsAnswered(
  signal?: AbortSignal
): Promise<void> {
  signal?.throwIfAborted()
  if (abandoned.count)
    await new Promise<void>((resolve) => {
      const check = () => {
        if (abandoned.count) return
        done()
      }
      const done = () => {
        clearTimeout(timer)
        waiters.delete(check)
        signal?.removeEventListener('abort', done)
        resolve()
      }
      const timer = setTimeout(done, UNANSWERED_GRACE_MS)
      waiters.add(check)
      signal?.addEventListener('abort', done, { once: true })
    })
  // A run stopped while it waited starts nothing new.
  signal?.throwIfAborted()
  if (abandoned.count) throw new VolumeNotAnswering()
}

/** Counts `settled` as unanswered from now until it settles. */
export function countUntilSettled(settled: Promise<unknown>): void {
  abandoned.count++
  void settled
    .catch(() => {})
    .finally(() => {
      abandoned.count--
      for (const waiter of [...waiters]) waiter()
    })
}

/**
 * `work`, or a rejection as soon as `signal` aborts. Work given up on is
 * counted until it settles.
 */
export function untilAborted<T>(
  work: Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  if (!signal) return work
  let settled = false
  const tracked = work.finally(() => {
    settled = true
  })
  tracked.catch(() => {})
  const giveUp = () => {
    if (!settled) countUntilSettled(tracked)
  }
  if (signal.aborted) {
    giveUp()
    return Promise.reject(signal.reason)
  }
  let onAbort = () => {}
  return Promise.race([
    tracked,
    new Promise<never>((_, reject) => {
      onAbort = () => {
        giveUp()
        reject(signal.reason)
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }),
  ]).finally(() => signal.removeEventListener('abort', onAbort))
}
