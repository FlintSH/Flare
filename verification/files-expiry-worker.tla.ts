/**
 * Formal model of `lib/files/expiry.ts` (`claim`, `applyFileExpiration`,
 * `recordFailure`, `cancelFileExpiration`).
 *
 * Verifies the fixed implementation where `claim` returns the written
 * `claimedAt` timestamp and `recordFailure` fences its UPDATE by
 * `where: { id: job.id, status: 'PROCESSING', updatedAt: claimedAt }`.
 */

type Worker = 'w1' | 'w2'
type JobStatus = 'SCHEDULED' | 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED'

let status: JobStatus = 'SCHEDULED'
let updatedAt = 1
let retryCount = 0
const MAX_RETRIES = 1
let leaseExpired = false
let fileDeleted = false
let cancelled = false

let worker: {
  w1: {
    phase: 'idle' | 'claimed' | 'failed'
    claimedAt: number
    readRetries: number
  }
  w2: {
    phase: 'idle' | 'claimed' | 'failed'
    claimedAt: number
    readRetries: number
  }
} = {
  w1: { phase: 'idle', claimedAt: 0, readRetries: 0 },
  w2: { phase: 'idle', claimedAt: 0, readRetries: 0 },
}

export const claim = (w: Worker) => {
  if (worker[w].phase !== 'idle') return
  const canClaim =
    status === 'SCHEDULED' ||
    status === 'PENDING' ||
    (status === 'PROCESSING' && leaseExpired)
  if (!canClaim) return
  if (updatedAt >= 4) return
  updatedAt += 1
  status = 'PROCESSING'
  leaseExpired = false
  worker[w] = {
    phase: 'claimed',
    claimedAt: updatedAt,
    readRetries: retryCount,
  }
}

export const expireLease = () => {
  if (status !== 'PROCESSING' || leaseExpired) return
  leaseExpired = true
}

export const applySuccess = (w: Worker) => {
  if (worker[w].phase !== 'claimed') return
  worker[w] = { phase: 'idle', claimedAt: 0, readRetries: 0 }
  if (status === 'COMPLETED') return
  if (!cancelled && !fileDeleted) {
    fileDeleted = true
  }
  status = 'COMPLETED'
  leaseExpired = false
}

export const applyError = (w: Worker) => {
  if (worker[w].phase !== 'claimed') return
  worker[w] = {
    phase: 'failed',
    claimedAt: worker[w].claimedAt,
    readRetries: worker[w].readRetries,
  }
}

// Fixed `recordFailure`: fenced by BOTH status === 'PROCESSING' AND updatedAt === claimedAt.
export const recordFailure = (w: Worker) => {
  const state = worker[w]
  if (state.phase !== 'failed') return
  worker[w] = { phase: 'idle', claimedAt: 0, readRetries: 0 }
  if (status === 'PROCESSING' && updatedAt === state.claimedAt) {
    if (state.readRetries < MAX_RETRIES) {
      status = 'PENDING'
      retryCount += 1
    } else {
      status = 'FAILED'
    }
    leaseExpired = false
  }
}

export const cancel = () => {
  if (cancelled || fileDeleted || status === 'COMPLETED' || status === 'FAILED')
    return
  cancelled = true
  status = 'COMPLETED'
  leaseExpired = false
}

/** An active worker's claim is never clobbered back to PENDING/FAILED by a stale worker. */
export const activeClaimNotClobbered = () => {
  const w1Active =
    worker.w1.phase !== 'idle' && worker.w1.claimedAt === updatedAt
  const w2Active =
    worker.w2.phase !== 'idle' && worker.w2.claimedAt === updatedAt
  if (!w1Active && !w2Active) return true
  return status === 'PROCESSING' || status === 'COMPLETED'
}

/** A cancelled file is never deleted by an expiration worker. */
export const cancelledNeverDeleted = () => !(cancelled && fileDeleted)

/** Retry count never exceeds MAX_RETRIES. */
export const retriesBounded = () => retryCount <= MAX_RETRIES
