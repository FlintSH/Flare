/**
 * Formal model of `lib/users/export-jobs.ts` (`startExport`, `discardExport`,
 * `claimExport`, `runExport`, `recordFailedRun`, `expireExports`).
 *
 * Verifies the fixed implementation:
 * - `claimExport` caps `attempts` at `EXPORT_ATTEMPTS` and leaves `path = null`
 *   when claiming a crashed final attempt, so `attempts <= EXPORT_ATTEMPTS`
 *   always holds and no phantom ZIP path is allocated or queued for deletion.
 * - `held(row)` fences all `runExport` updates by `id`, `status: 'running'`,
 *   and `leaseId`, preventing stale workers from clobbering a newer claim.
 * - Live `'ready'` export ZIPs are never queued for deletion, and every
 *   superseded/cancelled/expired/failed run's ZIP is queued for deletion.
 */

type RowStatus = 'none' | 'queued' | 'running' | 'ready' | 'failed'
type WorkerPhase = 'idle' | 'running' | 'uploaded' | 'failed'

const EXPORT_ATTEMPTS = 2

let rowStatus: RowStatus = 'none'
let rowId = 0
let nextRowId = 1
let attempts = 0
let leaseId = 0
let nextLeaseId = 1
let leaseExpired = false
let rowZip = 0
let rowExpired = false

// Track up to 4 allocated ZIP slots: 0=unused, 1=live/written, 2=deletion_queued
let zip1 = 0
let zip2 = 0
let zip3 = 0
let zip4 = 0
let nextZip = 1

let w1: {
  phase: WorkerPhase
  lease: number
  rowId: number
  attempts: number
  zip: number
} = {
  phase: 'idle',
  lease: 0,
  rowId: 0,
  attempts: 0,
  zip: 0,
}
let w2: {
  phase: WorkerPhase
  lease: number
  rowId: number
  attempts: number
  zip: number
} = {
  phase: 'idle',
  lease: 0,
  rowId: 0,
  attempts: 0,
  zip: 0,
}

let lastWriterLease = 0
let readyZipDeleted = false

function setZipState(z: number, s: number) {
  if (z === 1) zip1 = s
  else if (z === 2) zip2 = s
  else if (z === 3) zip3 = s
  else if (z === 4) zip4 = s
}

function getZipState(z: number): number {
  if (z === 1) return zip1
  if (z === 2) return zip2
  if (z === 3) return zip3
  if (z === 4) return zip4
  return 0
}

function queueZipDeletion(z: number) {
  if (z === 0) return
  if (rowStatus === 'ready' && rowZip === z) {
    readyZipDeleted = true
  }
  setZipState(z, 2)
}

function getWorker(w: 'w1' | 'w2') {
  return w === 'w1' ? w1 : w2
}

function setWorker(
  w: 'w1' | 'w2',
  val: {
    phase: WorkerPhase
    lease: number
    rowId: number
    attempts: number
    zip: number
  }
) {
  if (w === 'w1') w1 = val
  else w2 = val
}

/** `startExport(userId, replaces)` */
export const startExport = (matchesCurrent: boolean) => {
  if (nextRowId > 2) return
  if (rowStatus !== 'none' && !rowExpired) {
    const active = rowStatus === 'queued' || rowStatus === 'running'
    if (active || !matchesCurrent) return
  }
  if (rowStatus !== 'none') {
    const oldZip = rowZip
    rowStatus = 'none'
    rowZip = 0
    leaseId = 0
    leaseExpired = false
    queueZipDeletion(oldZip)
  }
  rowId = nextRowId++
  rowStatus = 'queued'
  attempts = 0
  leaseId = 0
  leaseExpired = false
  rowZip = 0
  rowExpired = false
}

/** `discardExport(userId, id)` */
export const discardExport = (matchesCurrent: boolean) => {
  if (rowStatus === 'none' || !matchesCurrent) return
  const oldZip = rowZip
  rowStatus = 'none'
  rowZip = 0
  leaseId = 0
  leaseExpired = false
  rowExpired = false
  queueZipDeletion(oldZip)
}

/**
 * Fixed `claimExport(storage)`:
 * caps `attempts` at `EXPORT_ATTEMPTS` and only allocates a new ZIP path when
 * `attempts < EXPORT_ATTEMPTS`; a recovery claim after the final attempt leaves
 * `path = null` so `runExport` marks it failed without allocating a phantom ZIP.
 */
export const claimExport = (w: 'w1' | 'w2') => {
  const worker = getWorker(w)
  if (worker.phase !== 'idle') return
  if (nextLeaseId > 4 || nextZip > 4) return
  const claimable =
    rowStatus === 'queued' || (rowStatus === 'running' && leaseExpired)
  if (!claimable) return

  const prevZip = rowZip
  const newLease = nextLeaseId++
  const canRunNewZip = attempts < EXPORT_ATTEMPTS
  const newZip = canRunNewZip ? nextZip++ : 0

  rowStatus = 'running'
  attempts = Math.min(attempts + 1, EXPORT_ATTEMPTS)
  leaseId = newLease
  leaseExpired = false
  rowZip = newZip
  if (newZip > 0) setZipState(newZip, 1)

  queueZipDeletion(prevZip)

  setWorker(w, {
    phase: 'running',
    lease: newLease,
    rowId,
    attempts,
    zip: newZip,
  })
}

export const expireLease = () => {
  if (rowStatus !== 'running' || leaseExpired) return
  leaseExpired = true
}

/** Worker uploads ZIP or hits a failure (or notices attempts > EXPORT_ATTEMPTS). */
export const finishWork = (
  w: 'w1' | 'w2',
  outcome: 'ok' | 'fail' | 'crash'
) => {
  const worker = getWorker(w)
  if (worker.phase !== 'running') return
  if (outcome === 'crash') {
    // Process dies without recording failure; lease will expire.
    setWorker(w, { phase: 'idle', lease: 0, rowId: 0, attempts: 0, zip: 0 })
    return
  }
  if (
    worker.attempts > EXPORT_ATTEMPTS ||
    worker.zip === 0 ||
    outcome === 'fail'
  ) {
    setWorker(w, { ...worker, phase: 'failed' })
  } else {
    setWorker(w, { ...worker, phase: 'uploaded' })
  }
}

/** Final ready save (`updateMany({ where: held(row), data: { status: 'ready' } })`). */
export const commitReady = (w: 'w1' | 'w2') => {
  const worker = getWorker(w)
  if (worker.phase !== 'uploaded') return
  setWorker(w, { phase: 'idle', lease: 0, rowId: 0, attempts: 0, zip: 0 })
  if (
    rowId === worker.rowId &&
    rowStatus === 'running' &&
    leaseId === worker.lease
  ) {
    lastWriterLease = worker.lease
    rowStatus = 'ready'
    leaseId = 0
    leaseExpired = false
  }
}

/** `recordFailedRun(row)` */
export const recordFailure = (w: 'w1' | 'w2') => {
  const worker = getWorker(w)
  if (worker.phase !== 'failed') return
  setWorker(w, { phase: 'idle', lease: 0, rowId: 0, attempts: 0, zip: 0 })
  if (rowId === worker.rowId && leaseId === worker.lease) {
    lastWriterLease = worker.lease
    const oldZip = rowZip
    rowZip = 0
    leaseId = 0
    leaseExpired = false
    queueZipDeletion(oldZip)
    if (worker.attempts >= EXPORT_ATTEMPTS) {
      rowStatus = 'failed'
    } else {
      rowStatus = 'queued'
    }
  }
}

/** Lifetime elapses on a finished/failed export. */
export const markExpired = () => {
  if ((rowStatus !== 'ready' && rowStatus !== 'failed') || rowExpired) return
  rowExpired = true
}

/** `expireExports()` */
export const expireExport = () => {
  if (rowStatus === 'none' || !rowExpired) return
  const oldZip = rowZip
  rowStatus = 'none'
  rowZip = 0
  leaseId = 0
  leaseExpired = false
  rowExpired = false
  queueZipDeletion(oldZip)
}

/** Invariant: `attempts` never exceeds `EXPORT_ATTEMPTS`. */
export const attemptsBounded = () => attempts <= EXPORT_ATTEMPTS

/** Temporal action property: a new ZIP path is only allocated when `attempts < EXPORT_ATTEMPTS`.
 * @always
 */
export const noPhantomZip = (before: { nextZip: number; attempts: number }) =>
  nextZip === before.nextZip || before.attempts < EXPORT_ATTEMPTS

/** Invariant: a live ready export's ZIP is never queued for deletion. */
export const liveReadyZipNotDeleted = () =>
  !readyZipDeleted && (rowStatus !== 'ready' || getZipState(rowZip) === 1)

/** Invariant: every non-current allocated ZIP has been queued for deletion (no orphans). */
export const noOrphanedZips = () => {
  const check = (z: number) =>
    getZipState(z) !== 1 || (rowStatus !== 'none' && rowZip === z)
  return check(1) && check(2) && check(3) && check(4)
}

/** Temporal action property: an unexpired running claim can only be finished by its own lease holder.
 * @always
 */
export const noStaleClobber = (before: {
  rowStatus: RowStatus
  leaseId: number
  leaseExpired: boolean
}) => {
  if (before.rowStatus !== 'running' || before.leaseExpired) return true
  if (rowStatus === 'none' || rowStatus === 'running') return true
  return lastWriterLease === before.leaseId
}
