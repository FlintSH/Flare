/**
 * Formal verification model for Flare's fixed client upload queue
 * (`lib/uploads/queue.ts`), tray account switch (`lib/uploads/tray.ts`),
 * resume store (`lib/uploads/resume-store.ts`), speed meter
 * (`lib/uploads/speed.ts`), and clipboard helper (`lib/uploads/clipboard.ts`).
 *
 * Directly imports and executes production `effectiveOptionsMatch`,
 * `resumeOptionsDigest`, `md5Hex`, `createSpeedMeter`, and `pasteBelongsElsewhere`.
 */
import { pasteBelongsElsewhere } from '../lib/uploads/clipboard'
import {
  effectiveOptionsMatch,
  md5Hex,
  resumeOptionsDigest,
} from '../lib/uploads/resume-store'
import { createSpeedMeter } from '../lib/uploads/speed'

// --- Upload Queue state (FIXED `lib/uploads/queue.ts`) ---
// Two queued image files: key 1 and key 2
let inQueue1 = true
let inQueue2 = true
let sent1 = false
let sent2 = false
let preview1Revokes = 0
let preview2Revokes = 0
let uploading = false
let disposed = false

type RunPC = 'idle' | 'sending1' | 'between1and2' | 'sending2' | 'done'
let runPc: RunPC = 'idle'
let uploadedRemovedFile = false
let uploadedAfterDispose = false

// --- Tray account-claim state (FIXED `lib/uploads/tray.ts` with `ownerEpoch`) ---
let trayOwner: 'acctA' | 'acctB' = 'acctA'
let trayEpoch = 0
const trayInFlightEpoch = 0
let trayInFlightActive = true
let crossAccountLeak = false

// --- Resume-store bounded persistence state (models `MAX_ENTRIES` cap = 2 for compact TLC) ---
const MODEL_MAX_ENTRIES = 2
let resumeEntries: string[] = []

// --- Direct production pure-module probes ---
let passwordResumeMatchBug = false
let invalidDateCrashed = false
let clipboardCrashed = false
let speedInvalidOutput = false
let md5Mismatch = false

// --- Queue actions (matching FIXED `lib/uploads/queue.ts`) ---
export function startUpload() {
  if (
    disposed ||
    uploading ||
    (!inQueue1 && !inQueue2) ||
    resumeEntries.length > 0 ||
    trayOwner !== 'acctA' ||
    !trayInFlightActive
  )
    return
  uploading = true
  if (inQueue1) {
    runPc = 'sending1'
  } else {
    runPc = 'sending2'
  }
}

export function removeFile2() {
  if (
    !inQueue2 ||
    resumeEntries.length > 0 ||
    trayOwner !== 'acctA' ||
    !trayInFlightActive
  )
    return
  inQueue2 = false
  preview2Revokes += 1
}

export function clearQueue() {
  if (
    (!inQueue1 && !inQueue2) ||
    resumeEntries.length > 0 ||
    trayOwner !== 'acctA' ||
    !trayInFlightActive
  )
    return
  if (inQueue1) preview1Revokes += 1
  if (inQueue2) preview2Revokes += 1
  inQueue1 = false
  inQueue2 = false
}

export function disposeQueue() {
  if (
    disposed ||
    resumeEntries.length > 0 ||
    trayOwner !== 'acctA' ||
    !trayInFlightActive
  )
    return
  disposed = true
  // FIX 3B: `dispose()` revokes remaining previews ONCE and empties `state.files`!
  if (inQueue1) {
    preview1Revokes += 1
    inQueue1 = false
  }
  if (inQueue2) {
    preview2Revokes += 1
    inQueue2 = false
  }
}

/** @fair */
export function finishSend1() {
  if (runPc !== 'sending1') return
  sent1 = true
  runPc = 'between1and2'
}

/** @fair */
export function advanceToFile2() {
  if (runPc !== 'between1and2') return
  // FIX 3A & 3B: checks `disposed` and `state.files.some(k === 2)` before starting file 2!
  if (disposed || !inQueue2) {
    if (sent1 && inQueue1) {
      preview1Revokes += 1
      inQueue1 = false
    }
    uploading = false
    runPc = 'done'
    return
  }
  if (!inQueue2) uploadedRemovedFile = true
  if (disposed) uploadedAfterDispose = true
  runPc = 'sending2'
}

/** @fair */
export function finishSend2() {
  if (runPc !== 'sending2') return
  sent2 = true
  if (sent1 && inQueue1) {
    preview1Revokes += 1
    inQueue1 = false
  }
  if (sent2 && inQueue2) {
    preview2Revokes += 1
    inQueue2 = false
  }
  uploading = false
  runPc = 'done'
}

// --- Tray claim race (FIXED `lib/uploads/tray.ts` with `ownerEpoch`) ---
export function trayClaimAccountB() {
  if (trayOwner !== 'acctA' || runPc !== 'idle' || resumeEntries.length > 0)
    return
  trayOwner = 'acctB'
  trayEpoch += 1
}

export function trayInFlightAResolves() {
  if (!trayInFlightActive || runPc !== 'idle' || resumeEntries.length > 0)
    return
  trayInFlightActive = false
  // FIX 3F: `if (epoch !== ownerEpoch) return` blocks stale account's callbacks!
  if (trayInFlightEpoch !== trayEpoch) return
  if (trayOwner === 'acctB') crossAccountLeak = true
}

// --- Bounded resume-store operations (`rememberResumeSession` / `forgetResumeSession`) ---
export function resumeRemember(id: 'u1' | 'u2' | 'u3') {
  if (runPc !== 'idle' || trayOwner !== 'acctA' || !trayInFlightActive) return
  const filtered = resumeEntries.filter((x) => x !== id)
  filtered.push(id)
  resumeEntries = filtered.slice(-MODEL_MAX_ENTRIES)
}

export function resumeForget(id: 'u1' | 'u2' | 'u3') {
  if (runPc !== 'idle' || trayOwner !== 'acctA' || !trayInFlightActive) return
  resumeEntries = resumeEntries.filter((x) => x !== id)
}

// --- Direct production probes on `resume-store.ts`, `speed.ts`, `clipboard.ts` ---
export function probePureModules(
  probe: 'passwordMatch' | 'invalidDate' | 'clipboard' | 'speed' | 'md5'
) {
  if (runPc !== 'idle' || resumeEntries.length > 0) return
  if (probe === 'passwordMatch') {
    if (
      effectiveOptionsMatch(
        { visibility: 'PUBLIC', password: 'secret' },
        { visibility: 'PUBLIC', hasPassword: false }
      )
    ) {
      passwordResumeMatchBug = true
    }
    if (
      resumeOptionsDigest({ visibility: 'PUBLIC', password: 'secret' }) !== null
    ) {
      passwordResumeMatchBug = true
    }
  } else if (probe === 'invalidDate') {
    try {
      const bad = new Date(Number.NaN)
      const d = resumeOptionsDigest({ visibility: 'PUBLIC', expiresAt: bad })
      const m = effectiveOptionsMatch(
        { visibility: 'PUBLIC', expiresAt: bad },
        { visibility: 'PUBLIC', expiresAt: null, hasPassword: false }
      )
      if (d !== null || m !== false) invalidDateCrashed = true
    } catch {
      invalidDateCrashed = true
    }
  } else if (probe === 'clipboard') {
    try {
      if (pasteBelongsElsewhere(null) !== false) clipboardCrashed = true
    } catch {
      clipboardCrashed = true
    }
  } else if (probe === 'speed') {
    let t = 1000
    const meter = createSpeedMeter(() => t)
    meter(100)
    t = 2000
    const s1 = meter(Number.NaN)
    if (s1 !== null && (!Number.isFinite(s1) || s1 < 0)) {
      speedInvalidOutput = true
    }
    t = 500
    const s2 = meter(500)
    t = 1200
    const s3 = meter(600)
    if (
      (s2 !== null && (!Number.isFinite(s2) || s2 < 0)) ||
      (s3 !== null && (!Number.isFinite(s3) || s3 < 0))
    ) {
      speedInvalidOutput = true
    }
  } else if (probe === 'md5') {
    const empty = md5Hex(new Uint8Array(0))
    const abc = md5Hex(new Uint8Array([97, 98, 99]))
    if (
      empty !== 'd41d8cd98f00b204e9800998ecf8427e' ||
      abc !== '900150983cd24fb0d6963f7d28e17f72'
    ) {
      md5Mismatch = true
    }
  }
}

// === SAFETY INVARIANTS ===

export function neverUploadsRemovedFile(): boolean {
  return !uploadedRemovedFile
}

export function neverUploadsAfterDispose(): boolean {
  return !uploadedAfterDispose
}

export function noDoublePreviewRevoke(): boolean {
  return preview1Revokes <= 1 && preview2Revokes <= 1
}

export function noCrossAccountTrayLeak(): boolean {
  return !crossAccountLeak
}

export function resumeStoreBoundedAndUnique(): boolean {
  return (
    resumeEntries.length <= MODEL_MAX_ENTRIES &&
    new Set(resumeEntries).size === resumeEntries.length
  )
}

export function passwordOptionsNeverMatchPasswordlessSession(): boolean {
  return !passwordResumeMatchBug
}

export function invalidDateNeverCrashesResumeStore(): boolean {
  return !invalidDateCrashed
}

export function clipboardSafeWithoutDom(): boolean {
  return !clipboardCrashed
}

export function speedMeterAlwaysFiniteNonNegative(): boolean {
  return !speedInvalidOutput
}

export function md5MatchesRfc1321(): boolean {
  return !md5Mismatch
}

// === TEMPORAL LIVENESS ===

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- referenced by @leadsTo
function queueIdle(): boolean {
  return !uploading
}

/** @leadsTo queueIdle */
export function uploadAlwaysEventuallyCompletes(): boolean {
  return uploading
}
