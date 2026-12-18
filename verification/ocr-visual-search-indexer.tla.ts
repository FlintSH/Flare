/**
 * Formal model of:
 * 1. `lib/search/visual/indexer.ts`:
 *    - Fixed `queueExistingFiles` taking `lockSettings(tx)` and calling
 *      `readConfig(tx)` inside the transaction (matching `dropSwitchedOff`
 *      and `release` lock order: `lockSettings -> File`), preventing stale
 *      enqueues after disabling OCR/visual search + `dropSwitchedOff`.
 *    - Fixed `claim` sort comparator satisfying strict weak ordering
 *      (`a.id < b.id ? 1 : a.id > b.id ? -1 : 0`).
 *    - `release` lease fencing (`WHERE searchIndexPendingAt = held`).
 * 2. `lib/search/visual/vectors.ts`:
 *    - Fixed `frameLengths` (`Number.isSafeInteger(width) && width > 0` +
 *      `Math.max(0, ...)` radicand) and `selectMatches` (`limit <= 0 || NaN`).
 * 3. `lib/ocr/queue.ts`:
 *    - Fixed `add` using `prisma.file.updateMany` (survives concurrent file delete).
 *    - Fixed `workFor` wrapping `charge.refund()` in `.catch(() => {})` when
 *      joining in-flight work.
 *    - Single-slot concurrency, deduplication, and reservation accounting.
 */

// Independent subsystem selector so TLC explores S1 + S2 + S3 cleanly.
type Mode = 'init' | 'indexer' | 'ocr' | 'vectors'
let mode: Mode = 'init'

export const selectMode = (next: 'indexer' | 'ocr' | 'vectors') => {
  if (mode !== 'init') return
  mode = next
}

// --- Part 1: Visual Search Indexer (`lib/search/visual/indexer.ts`) ---
let ocrEnabled = true
let settingsLock: 'admin' | 'drop' | 'queue' | null = null

let filePending = false
let fileOcrQueued = false
let fileLease: 0 | 1 | 2 = 0
let droppedAfterDisable = false
let comparatorOk = true

// Fixed `queueExistingFiles`: acquires `lockSettings(tx)`, calls `readConfig(tx)`,
// and updates `File` rows atomically inside the same transaction.
export const queueExistingFiles = () => {
  if (mode !== 'indexer' || settingsLock !== null) return
  settingsLock = 'queue'
  if (ocrEnabled) {
    filePending = true
    fileOcrQueued = true
  }
  settingsLock = null
}

// Admin disables OCR under `lockSettings`, then `dropSwitchedOff` acquires
// `lockSettings`, re-reads config, and clears queued flags.
export const adminDisableAndDrop = () => {
  if (mode !== 'indexer' || !ocrEnabled || settingsLock !== null) return
  settingsLock = 'admin'
  ocrEnabled = false
  settingsLock = null
  settingsLock = 'drop'
  if (!ocrEnabled) {
    filePending = false
    fileOcrQueued = false
    fileLease = 0
    droppedAfterDisable = true
  }
  settingsLock = null
}

let w1Lease: 0 | 1 | 2 = 0
let w2Lease: 0 | 1 | 2 = 0
let leaseSeq: 0 | 1 | 2 = 0

export const workerClaim = (w: 'w1' | 'w2') => {
  if (mode !== 'indexer' || !filePending || leaseSeq >= 2) return
  if (w === 'w1' && w1Lease !== 0) return
  if (w === 'w2' && w2Lease !== 0) return
  leaseSeq = (leaseSeq + 1) as 1 | 2
  fileLease = leaseSeq
  if (w === 'w1') w1Lease = leaseSeq
  else w2Lease = leaseSeq
}

export const workerRelease = (w: 'w1' | 'w2') => {
  if (mode !== 'indexer') return
  const held = w === 'w1' ? w1Lease : w2Lease
  if (held === 0) return
  if (w === 'w1') w1Lease = 0
  else w2Lease = 0
  // Fenced by `WHERE searchIndexPendingAt = held`.
  if (fileLease === held) {
    filePending = false
    fileOcrQueued = false
    fileLease = 0
  }
}

// Fixed `claim` comparator in `lib/search/visual/indexer.ts`.
export const checkClaimComparator = (idA: 'f1' | 'f2', idB: 'f1' | 'f2') => {
  if (mode !== 'indexer') return
  const cmp = (a: string, b: string) => (a < b ? 1 : a > b ? -1 : 0)
  const ab = cmp(idA, idB)
  const ba = cmp(idB, idA)
  if (idA === idB && ab !== 0) comparatorOk = false
  if (ab !== -ba) comparatorOk = false
}

// --- Part 2: OCR Queue (`lib/ocr/queue.ts`) ---
let ocrSettingEnabled = true
let fileExists = true
let addPhase: 'idle' | 'readDisabled' = 'idle'
let lastAddOutcome: 'none' | 'updated' | 'noop' | 'p2025' = 'none'

let activeProcesses = 0
let inFlight = false
let admissionsLock = false
let reservedRequests = 0
let waitingRequests = 0
let req1Phase: 'idle' | 'charging' | 'joined' | 'aborted' = 'idle'
let req2Phase: 'idle' | 'joined' = 'idle'

export const ocrDisableSetting = () => {
  if (mode !== 'ocr' || !ocrSettingEnabled) return
  ocrSettingEnabled = false
}

export const ocrDeleteFile = () => {
  if (mode !== 'ocr' || !fileExists) return
  fileExists = false
}

export const ocrAddReadConfig = () => {
  if (mode !== 'ocr' || addPhase !== 'idle' || ocrSettingEnabled) return
  addPhase = 'readDisabled'
}

// Fixed `add`: uses `prisma.file.updateMany`, returning `{ count: 0 }` if deleted.
export const ocrAddMarkSkipped = () => {
  if (mode !== 'ocr' || addPhase !== 'readDisabled') return
  addPhase = 'idle'
  lastAddOutcome = fileExists ? 'updated' : 'noop'
}

export const ocrReqStartCharge = () => {
  if (mode !== 'ocr' || req1Phase !== 'idle' || inFlight || admissionsLock)
    return
  waitingRequests += 1
  reservedRequests += 1
  admissionsLock = true
  req1Phase = 'charging'
}

export const ocrBgEnqueueDuringCharge = () => {
  if (mode !== 'ocr' || inFlight) return
  inFlight = true
  activeProcesses = 1
}

// Second request arriving while work is in-flight joins directly without charging.
export const ocrReq2JoinInFlight = () => {
  if (mode !== 'ocr' || req2Phase !== 'idle' || !inFlight) return
  waitingRequests += 1
  req2Phase = 'joined'
}

// Fixed `workFor`: catches refund errors when joining work enqueued during charge.
export const ocrReqFinishCharge = (refundThrows: boolean) => {
  if (mode !== 'ocr' || req1Phase !== 'charging') return
  reservedRequests -= 1
  admissionsLock = false
  if (inFlight) {
    // `Promise.resolve().then(() => charge.refund()).catch(() => {})`:
    // whether refundThrows is true or false, joining succeeds cleanly.
    void refundThrows
    req1Phase = 'joined'
    return
  }
  inFlight = true
  activeProcesses = 1
  req1Phase = 'joined'
}

export const ocrWorkerFinish = () => {
  if (mode !== 'ocr' || !inFlight) return
  inFlight = false
  activeProcesses = 0
  if (req1Phase === 'joined') {
    req1Phase = 'idle'
    waitingRequests -= 1
  }
  if (req2Phase === 'joined') {
    req2Phase = 'idle'
    waitingRequests -= 1
  }
}

// --- Part 3: Visual Vectors (`lib/search/visual/vectors.ts`) ---
let vectorsOk = true

// Fixed `selectMatches` & `frameLengths` boundary checks.
export const checkVectors = (limit: -1 | 0 | 1 | 5, width: -1 | 0 | 2) => {
  if (mode !== 'vectors') return
  const kept = [0.5, 0.48, 0.46]
  const selected = limit <= 0 || Number.isNaN(limit) ? [] : kept.slice(0, limit)
  if (limit <= 0 && selected.length !== 0) vectorsOk = false
  if (limit > 0 && selected.length > limit) vectorsOk = false

  const lengthsLen =
    !Number.isSafeInteger(width) || width <= 0 ? 0 : Math.floor(4 / width)
  if (lengthsLen < 0 || !Number.isFinite(lengthsLen)) vectorsOk = false
  // Clamped sqrt radicand never yields NaN even on tiny negative float noise.
  const norm = Math.sqrt(Math.max(0, -1e-16)) || 1
  if (!Number.isFinite(norm) || norm <= 0) vectorsOk = false
}

// --- Invariants ---

/** Once OCR is disabled and `dropSwitchedOff` ran, no stale `queueExistingFiles` may re-enqueue work for it. */
export const noQueuedWorkAfterDisableAndDrop = () =>
  !(droppedAfterDisable && !ocrEnabled && (filePending || fileOcrQueued))

/** `claim` comparator satisfies strict weak ordering (reflexivity and antisymmetry). */
export const claimComparatorStrictWeakOrder = () => comparatorOk

/** Stale worker release never clears a newer worker's active lease. */
export const activeLeaseProtected = () => {
  const w1Active = w1Lease !== 0 && w1Lease === fileLease
  const w2Active = w2Lease !== 0 && w2Lease === fileLease
  return (!w1Active && !w2Active) || filePending
}

/** `ocrQueue.add` never crashes with P2025 if the file disappears while checking config. */
export const ocrAddSurvivesDeletedFile = () => lastAddOutcome !== 'p2025'

/** `ocrQueue.request` joining in-flight work never aborts when `charge.refund()` fails.
 * @always
 */
export const ocrRefundFailureDoesNotAbortJoin = (before: {
  req1Phase: 'idle' | 'charging' | 'joined' | 'aborted'
  inFlight: boolean
}) => {
  if (
    before.req1Phase === 'charging' &&
    before.inFlight &&
    req1Phase !== 'charging'
  ) {
    return req1Phase === 'joined'
  }
  return req1Phase !== 'aborted'
}

/** OCR queue bounds and single-slot concurrency always hold. */
export const ocrQueueCountsValid = () =>
  activeProcesses <= 1 &&
  reservedRequests >= 0 &&
  reservedRequests <= 1 &&
  waitingRequests >= 0 &&
  waitingRequests <= 2

/** Visual vector helpers handle non-positive limits, bad widths, and float noise cleanly. */
export const visualVectorsSafe = () => vectorsOk
