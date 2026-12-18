/**
 * Formal verification model for Flare's upload capacity & quota subsystem:
 * directly imports and executes real production `storageQuotaBytes`,
 * `uploadCapacity`, and `assertFits` from `../lib/uploads/capacity`, and models
 * concurrent direct/chunked uploads publishing under `lockUserRow` (`finalize.ts`).
 */
import type { FlareConfig } from '../lib/config'
import {
  assertFits,
  storageQuotaBytes,
  uploadCapacity,
} from '../lib/uploads/capacity'
import { bytesToMB } from '../lib/utils/size'

const MB = 1024 * 1024

function makeConfig(
  quotaEnabled: boolean,
  quotaMb: number,
  maxUploadMb: number,
  unlimitedFileSize = false
): FlareConfig {
  return {
    settings: {
      general: {
        storage: {
          maxUploadSize: {
            value: maxUploadMb,
            unit: 'MB',
            unlimited: unlimitedFileSize,
          },
          quotas: {
            enabled: quotaEnabled,
            default: { value: quotaMb, unit: 'MB' },
          },
        },
      },
    },
  } as unknown as FlareConfig
}

const regularUser = { permissions: ['files.upload'] }
const bypassUser = { permissions: ['files.upload', 'quotas.bypass'] }
const adminUser = { permissions: ['administrator'] }

// Persistent quota / storage state for concurrent upload verification
// Quota = 2 MB (may be lowered to 1 MB mid-flight), max file size = 2 MB
let quotaEnabled = true
let quotaLimitMb = 2
let bypass = false
let usedBytes = 0
let committedSumBytes = 0
let committedFiles = 0

// Two concurrent uploads (u1: 1.5 MB, u2: 1.5 MB -> each fits alone, together exceed 2 MB!)
type UploadPC = 'idle' | 'prechecked' | 'streamed' | 'committed' | 'rejected'
let u1: UploadPC = 'idle'
let u2: UploadPC = 'idle'
let u1ObjectExists = false
let u2ObjectExists = false

// Adversarial / edge-case audit flags exercised against REAL `assertFits` / `uploadCapacity`
let invalidSizeAccepted = false
let negativeQuotaOffsetBypass = false
let nanCapacityBypass = false
let negativeUsedInflatedQuota = false
let bypassSkippedFileSizeLimit = false

function fitsSafe(
  cap: { fileBytes: number; quotaBytes: number },
  sizes: number | readonly number[]
): boolean {
  try {
    assertFits(cap, sizes)
    return true
  } catch {
    return false
  }
}

export function toggleBypass() {
  if (u1 !== 'idle' || u2 !== 'idle' || committedFiles > 0) return
  bypass = !bypass
}

export function toggleQuotaEnabled() {
  if (u1 !== 'idle' || u2 !== 'idle' || committedFiles > 0) return
  quotaEnabled = !quotaEnabled
}

export function adminLowersQuotaMidFlight() {
  if (!quotaEnabled || quotaLimitMb !== 2) return
  if (u1 !== 'streamed' && u2 !== 'streamed') return
  quotaLimitMb = 1
}

// --- Upload 1 (1.5 MB) ---
export function u1PrecheckAndStream() {
  if (u1 !== 'idle') return
  const cfg = makeConfig(quotaEnabled, quotaLimitMb, 2)
  const cap = uploadCapacity(
    cfg,
    bypass ? bypassUser : regularUser,
    bytesToMB(usedBytes)
  )
  const size = Math.floor(1.5 * MB)
  if (!fitsSafe(cap, size)) {
    u1 = 'rejected'
    return
  }
  u1ObjectExists = true
  u1 = 'streamed'
}

export function u1PublishUnderUserLock() {
  if (u1 !== 'streamed') return
  const cfg = makeConfig(quotaEnabled, quotaLimitMb, 2)
  const cap = uploadCapacity(
    cfg,
    bypass ? bypassUser : regularUser,
    bytesToMB(usedBytes)
  )
  const size = Math.floor(1.5 * MB)
  if (!fitsSafe(cap, size)) {
    // Cleanup uncommitted object on rejection
    u1ObjectExists = false
    u1 = 'rejected'
    return
  }
  usedBytes += size
  committedSumBytes += size
  committedFiles += 1
  u1 = 'committed'
}

// --- Upload 2 (1.5 MB) ---
export function u2PrecheckAndStream() {
  if (u2 !== 'idle') return
  const cfg = makeConfig(quotaEnabled, quotaLimitMb, 2)
  const cap = uploadCapacity(
    cfg,
    bypass ? bypassUser : regularUser,
    bytesToMB(usedBytes)
  )
  const size = Math.floor(1.5 * MB)
  if (!fitsSafe(cap, size)) {
    u2 = 'rejected'
    return
  }
  u2ObjectExists = true
  u2 = 'streamed'
}

export function u2PublishUnderUserLock() {
  if (u2 !== 'streamed') return
  const cfg = makeConfig(quotaEnabled, quotaLimitMb, 2)
  const cap = uploadCapacity(
    cfg,
    bypass ? bypassUser : regularUser,
    bytesToMB(usedBytes)
  )
  const size = Math.floor(1.5 * MB)
  if (!fitsSafe(cap, size)) {
    u2ObjectExists = false
    u2 = 'rejected'
    return
  }
  usedBytes += size
  committedSumBytes += size
  committedFiles += 1
  u2 = 'committed'
}

// --- Boundary & adversarial checks directly calling production `capacity.ts` ---
export function probeBoundaryCases(
  kind:
    | 'nan'
    | 'negative'
    | 'negBatch'
    | 'inf'
    | 'nanCap'
    | 'negUsed'
    | 'bypassSize'
) {
  const cfg = makeConfig(true, 1, 2)
  const cap = uploadCapacity(cfg, regularUser, 0)
  if (kind === 'nan') {
    if (fitsSafe(cap, Number.NaN) || fitsSafe(cap, [Number.NaN, 100])) {
      invalidSizeAccepted = true
    }
  } else if (kind === 'negative') {
    if (
      fitsSafe(cap, -1) ||
      fitsSafe(uploadCapacity(cfg, regularUser, 2), -2 * MB)
    ) {
      invalidSizeAccepted = true
    }
  } else if (kind === 'negBatch') {
    // Two 1 MB files exceed 1 MB quota, but a negative entry offsets their sum to 0!
    if (fitsSafe(cap, [MB, MB, -MB])) {
      negativeQuotaOffsetBypass = true
    }
  } else if (kind === 'inf') {
    const unlimitedCfg = makeConfig(false, 1, 2, true)
    const unlimitedCap = uploadCapacity(unlimitedCfg, bypassUser, 0)
    if (fitsSafe(unlimitedCap, Number.POSITIVE_INFINITY)) {
      invalidSizeAccepted = true
    }
  } else if (kind === 'nanCap') {
    const badCap = uploadCapacity(cfg, regularUser, Number.NaN)
    if (
      fitsSafe(badCap, 1024) ||
      fitsSafe({ fileBytes: Number.NaN, quotaBytes: MB }, 1024) ||
      fitsSafe({ fileBytes: MB, quotaBytes: Number.NaN }, 1024)
    ) {
      nanCapacityBypass = true
    }
  } else if (kind === 'negUsed') {
    const negUsedCap = uploadCapacity(cfg, regularUser, -5)
    const quota = storageQuotaBytes(cfg, regularUser)
    if (quota !== null && negUsedCap.quotaBytes > quota) {
      negativeUsedInflatedQuota = true
    }
  } else if (kind === 'bypassSize') {
    // `quotas.bypass` and `administrator` exempt from quota, NEVER from fileBytes!
    const bCap = uploadCapacity(cfg, bypassUser, 100)
    const aCap = uploadCapacity(cfg, adminUser, 100)
    if (fitsSafe(bCap, 2 * MB + 1) || fitsSafe(aCap, 2 * MB + 1)) {
      bypassSkippedFileSizeLimit = true
    }
  }
}

// === SAFETY INVARIANTS ===

/** Non-bypass users with quotas enabled can never commit bytes exceeding the active quota. */
/** @always */
export function commitNeverExceedsCurrentQuota(before: {
  committedFiles: number
}): boolean {
  if (committedFiles === before.committedFiles) return true
  if (!quotaEnabled || bypass) return true
  return usedBytes <= quotaLimitMb * MB
}

/** Recorded `storageUsed` must always match the exact sum of committed files. */
export function storageAccountingConserved(): boolean {
  return usedBytes === committedSumBytes
}

/** Rejected uploads must never leave uncommitted storage objects behind. */
export function rejectedUploadsCleanedUp(): boolean {
  return (
    (u1 !== 'rejected' || !u1ObjectExists) &&
    (u2 !== 'rejected' || !u2ObjectExists)
  )
}

/** `assertFits` must never accept NaN, negative, or infinite file sizes. */
export function rejectsInvalidFileSizes(): boolean {
  return !invalidSizeAccepted
}

/** Negative sizes in a batch must never offset positive sizes to bypass quota. */
export function rejectsNegativeQuotaOffset(): boolean {
  return !negativeQuotaOffsetBypass
}

/** Corrupted NaN capacity/storageUsed must fail closed, never open. */
export function nanCapacityFailsClosed(): boolean {
  return !nanCapacityBypass
}

/** Negative recorded `usedMb` must never inflate remaining quota above configured quota. */
export function negativeUsedNeverInflatesQuota(): boolean {
  return !negativeUsedInflatedQuota
}

/** `quotas.bypass` and `administrator` must still be subject to `fileBytes` limit. */
export function bypassStillEnforcesMaxFileSize(): boolean {
  return !bypassSkippedFileSizeLimit
}
