/**
 * Formal model of Flare's fixed chunked upload protocol (`lib/uploads/chunks.ts`),
 * modeling concurrent completion retries (`assembleChunkUpload`), commit
 * rollbacks, expiry sweeps (`forgetExpiredSession`), abandonment
 * (`abandonChunkUpload`), and late local part uploads (`receiveUploadPart` in
 * `lib/uploads/parts.ts`, then `recordUploadedPart`).
 *
 * This is one session of an account's own client. Its ID is random and never
 * opened again, so the session stays after the file is published or lost
 * (`forgetChunkUpload` leaves it alone) and answers a client that asks again.
 * A session an MCP upload URL opened publishes through the same steps, but is
 * opened under the same ID again: that is in `mcp-upload-sessions.tla.ts`.
 *
 * Every async `await` boundary is split into a distinct exported action so TLC
 * explores all concurrent interleavings across processes.
 */

// Persistent state: metadata file, storage backend, and database
let metaExists = true
let metaFresh = true
let multipartActive = true
let localPartsDir = true
let finalObjectExists = false
let dbCommitted = false
let commitCount = 0

// PostgreSQL advisory lock `withUploadLock(id)`
let lockHolder: 'none' | 'c1' = 'none'

// Actor 1: `completeChunkUpload` and its `assembleChunkUpload` (full step-by-step lifecycle including inner & commit failures)
type Complete1PC =
  | 'idle'
  | 'prechecked'
  | 'locked'
  | 'assembled'
  | 'commitFailed'
  | 'done'
  | 'failed'
let c1: Complete1PC = 'idle'

// Actor 2 (nondeterministically acts as either a concurrent `completeChunkUpload`
// retry OR `abandonChunkUpload` so both race against `c1`, `sweep`, and `part`)
type PeerPC =
  | 'idle'
  | 'c2Prechecked'
  | 'c2CatchCheck'
  | 'abandonPrechecked'
  | 'abandonUnlinked'
  | 'done'
let peer: PeerPC = 'idle'

// Actor 3: `cleanupTimer` / `getUploadMetadata` expiry sweep (`forgetExpiredSession`)
type SweepPC = 'idle' | 'sawExpired' | 'needAbort' | 'done'
let sweep: SweepPC = 'idle'
let sweepDestroyedFresh = false
let sweepAbortedInFlight = false

// Actor 4: late local `PUT /part/N` + `recordUploadedPart`
type PartPC = 'idle' | 'streamedToDisk' | 'needLocalCleanup' | 'done'
let part: PartPC = 'idle'

// Actor 5: `getChunkUploadStatus` racing S3 completion before DB commit
type StatusPC = 'idle' | 'sawNoSuchUpload' | 'completed' | 'notFound'
let statusProbe: StatusPC = 'idle'

// --- Clock & expiry ---
export function clockExpiresSession() {
  if (!metaExists || !metaFresh) return
  metaFresh = false
}

// --- Completer 1 (`completeChunkUpload`, then `assembleChunkUpload`) ---
export function c1Precheck() {
  if (c1 !== 'idle' || !metaExists || !metaFresh) return
  c1 = 'prechecked'
}

export function c1AcquireLock() {
  if (c1 !== 'prechecked' || lockHolder !== 'none') return
  if (!metaExists) {
    c1 = 'failed'
    return
  }
  if (!metaFresh) {
    // Expired inside `requireUploadMetadata(user, id, tx)`: unlinks under lock,
    // defers post-lock abort only if not yet committed.
    metaExists = false
    if (!dbCommitted) {
      multipartActive = false
      localPartsDir = false
    }
    c1 = dbCommitted ? 'done' : 'failed'
    return
  }
  lockHolder = 'c1'
  c1 = 'locked'
}

/** @fair */
export function c1Assemble() {
  if (c1 !== 'locked' || lockHolder !== 'c1') return
  if (dbCommitted) {
    lockHolder = 'none'
    c1 = 'done'
    return
  }
  if (!multipartActive) {
    lockHolder = 'none'
    c1 = 'failed'
    return
  }
  multipartActive = false
  localPartsDir = false
  finalObjectExists = true
  c1 = 'assembled'
}

/** @fair */
export function c1Commit() {
  if (c1 !== 'assembled' || lockHolder !== 'c1') return
  dbCommitted = true
  commitCount += 1
  lockHolder = 'none'
  c1 = 'done'
}

/** Inner failure (size/type/quota): deletes object while STILL holding lock. */
/** @fair */
export function c1FailInnerUnderLock() {
  if (c1 !== 'assembled' || lockHolder !== 'c1') return
  finalObjectExists = false
  lockHolder = 'none'
  c1 = 'failed'
}

/** Commit-time failure after inner callback returned: lock released, tx rolled back. */
/** @fair */
export function c1CommitRollback() {
  if (c1 !== 'assembled' || lockHolder !== 'c1') return
  lockHolder = 'none'
  c1 = 'commitFailed'
}

/** Post-commit-failure recovery: re-acquires `withUploadLock(id)` before deleting. */
export function c1CleanupAfterCommitFailure() {
  if (c1 !== 'commitFailed' || lockHolder !== 'none') return
  if (dbCommitted) {
    c1 = 'done'
    return
  }
  finalObjectExists = false
  c1 = 'failed'
}

// --- Peer Actor: concurrent `completeChunkUpload` retry OR `abandonChunkUpload` ---
export function c2Precheck() {
  if (peer !== 'idle' || !metaExists || !metaFresh) return
  peer = 'c2Prechecked'
}

export function c2LockTimeout() {
  if (peer !== 'c2Prechecked' || lockHolder === 'none') return
  peer = 'c2CatchCheck'
}

export function c2AcquireLockAndFinish() {
  if (peer !== 'c2Prechecked' || lockHolder !== 'none') return
  if (!metaExists || !metaFresh) {
    if (metaExists && !metaFresh) {
      metaExists = false
      if (!dbCommitted) {
        multipartActive = false
        localPartsDir = false
      }
    }
    peer = 'c2CatchCheck'
    return
  }
  if (dbCommitted) {
    peer = 'done'
    return
  }
  if (!multipartActive) {
    peer = 'c2CatchCheck'
    return
  }
  multipartActive = false
  localPartsDir = false
  finalObjectExists = true
  dbCommitted = true
  commitCount += 1
  peer = 'done'
}

export function c2CatchCleanup() {
  if (peer !== 'c2CatchCheck') return
  // FIX 1B: `c2` never set `assembled = true`, so it NEVER deletes `finalObjectExists`!
  peer = 'done'
}

export function abandonPrecheck() {
  if (peer !== 'idle' || !metaExists || !metaFresh) return
  peer = 'abandonPrechecked'
}

export function abandonUnderLock() {
  if (peer !== 'abandonPrechecked' || lockHolder !== 'none') return
  if (!metaExists || !metaFresh || dbCommitted) {
    peer = 'done'
    return
  }
  metaExists = false
  peer = 'abandonUnlinked'
}

export function abandonAbortStorage() {
  if (peer !== 'abandonUnlinked') return
  multipartActive = false
  localPartsDir = false
  peer = 'done'
}

// --- Expiry sweep (`forgetExpiredSession` under `withUploadLock`) ---
export function sweepObserveExpired() {
  if (sweep !== 'idle' || !metaExists || metaFresh) return
  sweep = 'sawExpired'
}

export function sweepLockAndUnlink() {
  if (sweep !== 'sawExpired' || lockHolder !== 'none') return
  // FIX 1A: re-reads metadata & checks freshness under `withUploadLock(id)`!
  if (!metaExists || metaFresh) {
    sweep = 'done'
    return
  }
  if (c1 === 'locked' || c1 === 'assembled') {
    sweepAbortedInFlight = true
  }
  const finished = dbCommitted
  metaExists = false
  sweep = finished ? 'done' : 'needAbort'
}

export function sweepPostLockAbort() {
  if (sweep !== 'needAbort') return
  if (c1 === 'locked' || c1 === 'assembled') {
    sweepAbortedInFlight = true
  }
  if (metaFresh && metaExists) {
    sweepDestroyedFresh = true
  }
  multipartActive = false
  localPartsDir = false
  sweep = 'done'
}

// --- Late local part upload (`PUT /part/N` + `recordUploadedPart`) ---
export function partStreamToDisk() {
  if (part !== 'idle' || !metaExists || !metaFresh) return
  localPartsDir = true
  part = 'streamedToDisk'
}

export function partRecordUnderLock() {
  if (part !== 'streamedToDisk' || lockHolder !== 'none') return
  if (!metaExists || !metaFresh) {
    if (metaExists && !metaFresh) {
      metaExists = false
      if (!dbCommitted) {
        multipartActive = false
        localPartsDir = false
      }
    }
    part = 'needLocalCleanup'
    return
  }
  if (dbCommitted) {
    // FIX 1C: 409 `alreadyComplete` triggers local parts dir cleanup in catch!
    part = 'needLocalCleanup'
    return
  }
  metaFresh = true
  part = 'done'
}

export function partCleanupOrphanLocalDir() {
  if (part !== 'needLocalCleanup') return
  localPartsDir = false
  part = 'done'
}

// --- Status probe (`getChunkUploadStatus` on `NoSuchUpload`) ---
export function statusObserveNoSuchUpload() {
  if (statusProbe !== 'idle' || multipartActive || dbCommitted) return
  statusProbe = 'sawNoSuchUpload'
}

/**
 * Waits for `withUploadLock(id)` before checking `tx.file.findFirst`, so a
 * status call that sees `NoSuchUpload` between `completeMultipartUpload` and
 * DB commit never returns a false 404.
 */
export function statusRecheckUnderLock() {
  if (statusProbe !== 'sawNoSuchUpload' || lockHolder !== 'none') return
  statusProbe = dbCommitted ? 'completed' : 'notFound'
}

// === SAFETY INVARIANTS ===

/** A committed DB row must always have its finalized storage object intact. */
export function noDanglingCommittedRow(): boolean {
  return !dbCommitted || finalObjectExists
}

/** `getChunkUploadStatus` never returns 404 for an upload that commits. */
export function noFalse404OnCompletedUpload(): boolean {
  return !(dbCommitted && statusProbe === 'notFound')
}

/** Expiry sweep must never abort or unlink an in-flight completion. */
export function noSweepAbortDuringCompletion(): boolean {
  return !sweepAbortedInFlight
}

/** Expiry sweep must never destroy a freshly refreshed session. */
export function noSweepDestroyingFreshSession(): boolean {
  return !sweepDestroyedFresh
}

/** Once committed and late part upload finishes, no orphan local parts dir remains. */
export function noOrphanLocalPartsAfterComplete(): boolean {
  return !(dbCommitted && part === 'done' && localPartsDir)
}

/** At most one completion commits the file row. */
export function noDuplicateCommit(): boolean {
  return commitCount <= 1
}

/** A committed upload is never abandoned after the fact. */
export function committedNeverAbandoned(): boolean {
  return !(dbCommitted && peer === 'abandonUnlinked')
}

/** No orphan final object remains once all completers terminate without committing. */
export function noOrphanFinalObjectWhenUncommitted(): boolean {
  const c1Terminal = c1 === 'idle' || c1 === 'done' || c1 === 'failed'
  const peerTerminal = peer === 'idle' || peer === 'done'
  return !(c1Terminal && peerTerminal && !dbCommitted && finalObjectExists)
}

// === TEMPORAL LIVENESS ===

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- referenced by @leadsTo
function lockFree(): boolean {
  return lockHolder === 'none'
}

/** @leadsTo lockFree */
export function lockAlwaysEventuallyReleased(): boolean {
  return lockHolder !== 'none'
}
