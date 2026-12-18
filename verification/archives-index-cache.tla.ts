/**
 * Formal model of `lib/archives/index-cache.ts` (`getArchiveIndex`, `startJob`,
 * `runJob`, `acquireSlot`, `releaseSlot`, `remember`, `clearArchiveIndexCache`,
 * and the abandoned-job watchdog).
 *
 * Verifies the fixed implementation:
 * - `remember(key, index)` subtracts any replaced entry's bytes before adding
 *   the new entry, maintaining exact `state.bytes === sum(ready.bytes)` and
 *   `state.bytes <= ARCHIVE_INDEX_CACHE_BYTES`.
 * - `startJob`'s `.then` skips `remember` when `job.dropped` is true, so a
 *   completing job never re-populates a cleared or abandoned cache.
 * - `clearArchiveIndexCache()` and the watchdog remove dropped jobs from
 *   `state.jobs` synchronously, so new callers never join a dropped job.
 * - `acquireSlot` / `releaseSlot` maintain `0 <= running <= CONCURRENCY` and
 *   exact slot accounting across aborts and completions.
 */

type Key = 'k1' | 'k2'
type Requester = 'r1' | 'r2'
type SlotId = 'j1' | 'j2'
type JobPhase = 'free' | 'queued' | 'running' | 'readDone' | 'aborted'

const CONCURRENCY = 1
const CACHE_BYTES = 3
const MAX_PER_REQUESTER = 1

let readyK1 = 0
let readyK2 = 0
let cacheBytes = 0

let running = 0
let queue: SlotId[] = []

// `state.jobs` map: maps each key to the SlotId currently registered, or null.
let jobsMap: { k1: SlotId | null; k2: SlotId | null } = { k1: null, k2: null }

// Concrete job instances (reusable once `.finally()` completes).
let slots: {
  j1: {
    phase: JobPhase
    key: Key
    requester: Requester
    dropped: boolean
    hasSlot: boolean
  }
  j2: {
    phase: JobPhase
    key: Key
    requester: Requester
    dropped: boolean
    hasSlot: boolean
  }
} = {
  j1: {
    phase: 'free',
    key: 'k1',
    requester: 'r1',
    dropped: false,
    hasSlot: false,
  },
  j2: {
    phase: 'free',
    key: 'k1',
    requester: 'r1',
    dropped: false,
    hasSlot: false,
  },
}

let joinedDroppedCount = 0

function getReady(k: Key): number {
  return k === 'k1' ? readyK1 : readyK2
}

function setReady(k: Key, bytes: number) {
  if (k === 'k1') readyK1 = bytes
  else readyK2 = bytes
}

function otherKey(k: Key): Key {
  return k === 'k1' ? 'k2' : 'k1'
}

function releaseSlot() {
  if (queue.length > 0) {
    const next = queue[0]
    queue = queue.slice(1)
    if (slots[next].phase === 'queued') {
      slots[next].phase = 'running'
      slots[next].hasSlot = true
    }
  } else {
    running -= 1
  }
}

// Fixed `remember(key, index)`: subtracts replaced entry's bytes before evicting & inserting.
function remember(key: Key, bytes: number) {
  if (bytes > CACHE_BYTES) return
  const existing = getReady(key)
  if (existing > 0) {
    setReady(key, 0)
    cacheBytes -= existing
  }
  const other = otherKey(key)
  if (cacheBytes + bytes > CACHE_BYTES && getReady(other) > 0) {
    cacheBytes -= getReady(other)
    setReady(other, 0)
  }
  setReady(key, bytes)
  cacheBytes += bytes
}

function countRequesterJobs(req: Requester): number {
  let count = 0
  if (jobsMap.k1 !== null && slots[jobsMap.k1].requester === req) count += 1
  if (jobsMap.k2 !== null && slots[jobsMap.k2].requester === req) count += 1
  return count
}

/** Caller invokes `getArchiveIndex(key, requester)`. */
export const requestIndex = (key: Key, req: Requester) => {
  // Cache hit
  if (getReady(key) > 0) return
  // Join existing job in `state.jobs`
  const existing = jobsMap[key]
  if (existing !== null) {
    if (slots[existing].dropped) {
      joinedDroppedCount += 1
    }
    return
  }
  // Enforce requester limit
  if (countRequesterJobs(req) >= MAX_PER_REQUESTER) return
  // Allocate free job slot
  const slotId: SlotId | null =
    slots.j1.phase === 'free' ? 'j1' : slots.j2.phase === 'free' ? 'j2' : null
  if (slotId === null) return

  jobsMap[key] = slotId
  if (running < CONCURRENCY) {
    running += 1
    slots[slotId] = {
      phase: 'running',
      key,
      requester: req,
      dropped: false,
      hasSlot: true,
    }
  } else {
    queue = [...queue, slotId]
    slots[slotId] = {
      phase: 'queued',
      key,
      requester: req,
      dropped: false,
      hasSlot: false,
    }
  }
}

/** `runJob` finishes `readArchive` and executes its `finally { releaseSlot() }`. */
export const finishRead = (id: SlotId) => {
  const job = slots[id]
  if (job.phase !== 'running') return
  job.hasSlot = false
  job.phase = 'readDone'
  releaseSlot()
}

/** Fixed `.then((index) => ...)` + `.finally()` for a resolved `runJob`. */
export const settleSuccess = (id: SlotId) => {
  const job = slots[id]
  if (job.phase !== 'readDone') return
  if (!job.dropped) {
    remember(job.key, 2)
  }
  if (jobsMap[job.key] === id) jobsMap[job.key] = null
  slots[id] = {
    phase: 'free',
    key: 'k1',
    requester: 'r1',
    dropped: false,
    hasSlot: false,
  }
}

/** Exercises `remember` overwriting an already-cached key with a new size. */
export const overwriteReady = (key: Key) => {
  if (getReady(key) === 0) return
  const nextSize = getReady(key) === 2 ? 1 : 2
  remember(key, nextSize)
}

/** `.then(_, onError)` + `.finally()` runs for an aborted job. */
export const settleAborted = (id: SlotId) => {
  const job = slots[id]
  if (job.phase !== 'aborted') return
  if (job.hasSlot) {
    job.hasSlot = false
    releaseSlot()
  }
  if (jobsMap[job.key] === id) jobsMap[job.key] = null
  slots[id] = {
    phase: 'free',
    key: 'k1',
    requester: 'r1',
    dropped: false,
    hasSlot: false,
  }
}

/** Fixed `clearArchiveIndexCache()` clears `state.jobs` synchronously before aborting. */
export const clearCache = () => {
  if (
    readyK1 === 0 &&
    readyK2 === 0 &&
    jobsMap.k1 === null &&
    jobsMap.k2 === null
  )
    return
  const j1Id = jobsMap.k1
  const j2Id = jobsMap.k2
  jobsMap = { k1: null, k2: null }
  const dropSlot = (id: SlotId | null) => {
    if (id === null) return
    const job = slots[id]
    job.dropped = true
    if (job.phase === 'queued') {
      queue = queue.filter((q) => q !== id)
      job.phase = 'aborted'
    } else if (job.phase === 'running') {
      job.phase = 'aborted'
    }
  }
  dropSlot(j1Id)
  dropSlot(j2Id)
  readyK1 = 0
  readyK2 = 0
  cacheBytes = 0
}

/** Fixed abandoned-job watchdog removes the job from `state.jobs` synchronously on drop. */
export const watchdogDrop = (id: SlotId) => {
  const job = slots[id]
  if (job.phase === 'free' || job.phase === 'aborted' || job.dropped) return
  job.dropped = true
  if (jobsMap[job.key] === id) jobsMap[job.key] = null
  if (job.phase === 'queued') {
    queue = queue.filter((q) => q !== id)
    job.phase = 'aborted'
  } else if (job.phase === 'running') {
    job.phase = 'aborted'
  }
}

/** Invariant: `state.bytes` always equals exact sum of `state.ready` entry sizes. */
export const bytesMatchReady = () => cacheBytes === readyK1 + readyK2

/** Invariant: cached bytes never exceed `ARCHIVE_INDEX_CACHE_BYTES`. */
export const bytesWithinBudget = () => cacheBytes <= CACHE_BYTES

/** Invariant: concurrency never exceeds `ARCHIVE_INDEX_CONCURRENCY` or goes negative. */
export const runningWithinConcurrency = () =>
  running >= 0 && running <= CONCURRENCY

/** Invariant: `state.running` equals the count of jobs currently holding a slot. */
export const runningMatchesSlots = () => {
  let held = 0
  if (slots.j1.hasSlot) held += 1
  if (slots.j2.hasSlot) held += 1
  return running === held
}

/** Invariant: no registered job in `state.jobs` is ever marked dropped. */
export const activeJobsNeverDropped = () => {
  if (jobsMap.k1 !== null && slots[jobsMap.k1].dropped) return false
  if (jobsMap.k2 !== null && slots[jobsMap.k2].dropped) return false
  return true
}

/** Invariant: per-requester job cap holds across `state.jobs`. */
export const requesterLimitRespected = () =>
  countRequesterJobs('r1') <= MAX_PER_REQUESTER &&
  countRequesterJobs('r2') <= MAX_PER_REQUESTER

/** Invariant: a new caller never joins a dropped job. */
export const noDroppedJobJoined = () => joinedDroppedCount === 0

/**
 * Action invariant: settling a dropped job never populates `state.ready`.
 * @always
 */
export const noStaleCacheWrite = (before: {
  slots: typeof slots
  readyK1: number
  readyK2: number
}) => {
  const j1DroppedSettled =
    before.slots.j1.phase === 'readDone' &&
    before.slots.j1.dropped &&
    slots.j1.phase === 'free'
  const j2DroppedSettled =
    before.slots.j2.phase === 'readDone' &&
    before.slots.j2.dropped &&
    slots.j2.phase === 'free'
  if (!j1DroppedSettled && !j2DroppedSettled) return true
  return readyK1 === before.readyK1 && readyK2 === before.readyK2
}
