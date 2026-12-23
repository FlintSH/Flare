/**
 * Formal model of Flare's fixed chunked upload protocol (`lib/uploads/chunks.ts`),
 * modeling concurrent completion retries (`assembleChunkUpload`/`joinParts`),
 * commit rollbacks, a lock that ends before storage is done, a database that
 * goes away once it is, expiry sweeps (`forgetExpiredSession`), abandonment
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

/** `abortUploadSessionStorage`: what was joined and never published goes, and then the parts. */
function freeStorage() {
  if (!dbCommitted) finalObjectExists = false
  multipartActive = false
  localPartsDir = false
}

// PostgreSQL advisory lock `withUploadLock(id)`
let lockHolder: 'none' | 'c1' = 'none'

// Actor 1: `completeChunkUpload` and its `joinParts` (full step-by-step lifecycle including every way to fail)
type Complete1PC =
  | 'idle'
  | 'prechecked'
  | 'locked'
  | 'assembled'
  | 'rolledBack'
  | 'done'
  | 'failed'
let c1: Complete1PC = 'idle'
let c1LostDatabase = false

// Actor 2 (nondeterministically acts as either a concurrent `completeChunkUpload`
// retry on another server OR `abandonChunkUpload` so both race against `c1`,
// `sweep`, and `part`)
type PeerPC =
  | 'idle'
  | 'c2Prechecked'
  | 'c2RolledBack'
  | 'abandonPrechecked'
  | 'abandonUnlinked'
  | 'done'
let peer: PeerPC = 'idle'

// Actor 3: `cleanupTimer` / `getUploadMetadata` expiry sweep (`forgetExpiredSession`)
type SweepPC = 'idle' | 'sawExpired' | 'needAbort' | 'foundNoFile' | 'done'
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

// --- Completer 1 (`completeChunkUpload`, then `joinParts`) ---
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
    if (!dbCommitted) freeStorage()
    c1 = dbCommitted ? 'done' : 'failed'
    return
  }
  lockHolder = 'c1'
  c1 = 'locked'
}

function c1HoldsLock(): boolean {
  return lockHolder === 'c1'
}

/** The transaction runs out of time while its storage is still at it, and the lock goes with it. */
export function c1LockEnds() {
  if (c1HoldsLock()) lockHolder = 'none'
}

/** Its transaction is over: rolled back, and the lock with it unless that had ended before. */
function c1RollBack() {
  if (c1HoldsLock()) lockHolder = 'none'
  c1 = 'rolledBack'
}

/** @fair */
export function c1Assemble() {
  if (c1 !== 'locked') return
  if (dbCommitted && lockHolder === 'c1') {
    lockHolder = 'none'
    c1 = 'done'
    return
  }
  // The parts are gone: joined by another, or by a server that stopped.
  if (!multipartActive) return c1RollBack()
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

/** The file is refused (size/type/quota), the commit fails, or the lock ended before it. */
/** @fair */
export function c1Refuse() {
  if (c1 !== 'assembled') return
  c1RollBack()
}

/**
 * The database goes away before the file is recorded in it, or the server
 * stops. Either way its lock is gone and the object stays: without a database
 * it cannot tell whether another request has published it.
 */
export function c1LosesDatabase() {
  if (c1 !== 'assembled' || lockHolder !== 'c1') return
  lockHolder = 'none'
  c1LostDatabase = true
  c1 = 'failed'
}

/** Whatever else failed, it re-acquires `withUploadLock(id)` and looks for a published file before deleting. */
export function c1CleanUp() {
  if (c1 !== 'rolledBack' || lockHolder !== 'none') return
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

/** It never got the lock, so it has put nothing in storage and deletes nothing. */
export function c2LockTimeout() {
  if (peer !== 'c2Prechecked' || lockHolder === 'none') return
  peer = 'done'
}

export function c2AcquireLockAndFinish() {
  if (peer !== 'c2Prechecked' || lockHolder !== 'none') return
  if (!metaExists || !metaFresh) {
    if (metaExists && !metaFresh) {
      metaExists = false
      if (!dbCommitted) freeStorage()
    }
    peer = 'done'
    return
  }
  if (dbCommitted) {
    peer = 'done'
    return
  }
  if (!multipartActive) {
    peer = 'c2RolledBack'
    return
  }
  multipartActive = false
  localPartsDir = false
  finalObjectExists = true
  dbCommitted = true
  commitCount += 1
  peer = 'done'
}

/** FIX 1B: `c2` found the parts gone, and deletes the object only under the lock and with no file published. */
export function c2CleanUp() {
  if (peer !== 'c2RolledBack' || lockHolder !== 'none') return
  if (!dbCommitted) finalObjectExists = false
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
  freeStorage()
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
  if (c1HoldsLock()) sweepAbortedInFlight = true
  const finished = dbCommitted
  metaExists = false
  sweep = finished ? 'done' : 'needAbort'
}

/** `cleanupUncommittedUpload`, without the lock: it looks for a file first and deletes after that. */
export function sweepLooksForFile() {
  if (sweep !== 'needAbort') return
  sweep = dbCommitted ? 'done' : 'foundNoFile'
}

export function sweepPostLockAbort() {
  if (sweep !== 'foundNoFile') return
  if (c1HoldsLock()) sweepAbortedInFlight = true
  if (metaFresh && metaExists) {
    sweepDestroyedFresh = true
  }
  finalObjectExists = false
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
      if (!dbCommitted) freeStorage()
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

/** Expiry sweep must never abort or unlink a completion that holds its lock. */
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

/**
 * No orphan final object remains once all completers terminate without
 * committing. One that lost the database leaves it, for as long as there is a
 * session whose end removes it.
 */
export function noOrphanFinalObjectWhenUncommitted(): boolean {
  const c1Terminal = c1 === 'idle' || c1 === 'done' || c1 === 'failed'
  const peerTerminal = peer === 'idle' || peer === 'done'
  const sweepTerminal = sweep === 'idle' || sweep === 'done'
  if (!c1Terminal || !peerTerminal || !sweepTerminal) return true
  return dbCommitted || !finalObjectExists || (c1LostDatabase && metaExists)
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
