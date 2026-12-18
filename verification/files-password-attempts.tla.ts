/**
 * Formal model of `lib/files/password-attempts.ts` (`admitFilePasswordAttempt`,
 * `settle`, `clearFilePasswordFailures`, and window expiration).
 *
 * Verifies the fixed implementation:
 * - `settle` decrements `pending` only on the exact `Bucket` instance it
 *   admitted against, never corrupting a newer bucket created after expiry or clear.
 * - `clearFilePasswordFailures` clears `failures` while preserving in-flight
 *   `pending` entries, deleting the bucket only when `pending` is empty.
 */

type Slot = 'r1' | 'r2'
type Guess = 'p1' | 'p2'

const LIMIT = 1

let nextBucketId = 1
let bucket: {
  id: number
  expired: boolean
  failures: Guess[]
  pendingP1: number
  pendingP2: number
} | null = null

let inflight: {
  r1: { guess: Guess; bucketId: number } | null
  r2: { guess: Guess; bucketId: number } | null
} = { r1: null, r2: null }

function pendingCount(
  b: { pendingP1: number; pendingP2: number },
  guess: Guess
): number {
  return guess === 'p1' ? b.pendingP1 : b.pendingP2
}

function addPending(
  b: { pendingP1: number; pendingP2: number },
  guess: Guess,
  delta: number
) {
  if (guess === 'p1') b.pendingP1 += delta
  else b.pendingP2 += delta
}

function liveBucket() {
  if (bucket && bucket.expired) {
    bucket = null
  }
  return bucket
}

function ensureBucket() {
  let b = liveBucket()
  if (!b) {
    if (nextBucketId > 3) return null
    b = {
      id: nextBucketId++,
      expired: false,
      failures: [],
      pendingP1: 0,
      pendingP2: 0,
    }
    bucket = b
  }
  return b
}

function usedDistinct(b: {
  failures: Guess[]
  pendingP1: number
  pendingP2: number
}): number {
  let used = b.failures.length
  if (b.pendingP1 > 0 && !b.failures.includes('p1')) used += 1
  if (b.pendingP2 > 0 && !b.failures.includes('p2')) used += 1
  return used
}

function clearFailuresPreservePending() {
  if (!bucket) return
  bucket.failures = []
  if (bucket.pendingP1 === 0 && bucket.pendingP2 === 0) {
    bucket = null
  }
}

export const admit = (slot: Slot, guess: Guess) => {
  if (inflight[slot] !== null) return
  const b = liveBucket()
  if (b) {
    const known = b.failures.includes(guess) || pendingCount(b, guess) > 0
    if (b.failures.length >= LIMIT || (!known && usedDistinct(b) >= LIMIT))
      return
  }
  const target = ensureBucket()
  if (!target) return
  addPending(target, guess, 1)
  inflight[slot] = { guess, bucketId: target.id }
}

/** @fair */
export const settle = (slot: Slot, correct: boolean) => {
  const req = inflight[slot]
  if (req === null) return
  inflight[slot] = null
  // Only decrement the exact bucket instance this attempt was admitted against.
  if (bucket && bucket.id === req.bucketId) {
    const remaining = Math.max(0, pendingCount(bucket, req.guess) - 1)
    if (req.guess === 'p1') bucket.pendingP1 = remaining
    else bucket.pendingP2 = remaining
  }
  if (!correct) {
    const live = ensureBucket()
    if (
      live &&
      live.failures.length < LIMIT &&
      !live.failures.includes(req.guess)
    ) {
      live.failures = [...live.failures, req.guess]
    }
  } else {
    clearFailuresPreservePending()
  }
}

export const clearOnRemembered = () => {
  if (!bucket) return
  clearFailuresPreservePending()
}

export const expireWindow = () => {
  if (!bucket || bucket.expired) return
  bucket.expired = true
}

export const pendingMatchesInflight = () => {
  if (!bucket || bucket.expired) return true
  let expectedP1 = 0
  let expectedP2 = 0
  if (inflight.r1 && inflight.r1.bucketId === bucket.id) {
    if (inflight.r1.guess === 'p1') expectedP1 += 1
    else expectedP2 += 1
  }
  if (inflight.r2 && inflight.r2.bucketId === bucket.id) {
    if (inflight.r2.guess === 'p1') expectedP1 += 1
    else expectedP2 += 1
  }
  return bucket.pendingP1 === expectedP1 && bucket.pendingP2 === expectedP2
}

export const failuresBounded = () => {
  if (!bucket || bucket.expired) return true
  return bucket.failures.length <= LIMIT
}

export const distinctPendingBounded = () => {
  if (!bucket || bucket.expired) return true
  let distinct = 0
  if (bucket.pendingP1 > 0) distinct += 1
  if (bucket.pendingP2 > 0) distinct += 1
  return distinct <= LIMIT
}

/** @always */
export const noNewAdmissionOverLimit = (before: {
  bucket: typeof bucket
  inflight: typeof inflight
}) => {
  if (!before.bucket || before.bucket.expired) return true
  if (usedDistinct(before.bucket) < LIMIT) return true
  // When the live bucket is already at or over LIMIT, no new unknown guess may be admitted.
  const checkSlot = (slot: Slot) => {
    const prev = before.inflight[slot]
    const curr = inflight[slot]
    if (prev !== null || curr === null) return true
    if (!before.bucket || curr.bucketId !== before.bucket.id) return true
    return (
      before.bucket.failures.includes(curr.guess) ||
      pendingCount(before.bucket, curr.guess) > 0
    )
  }
  return checkSlot('r1') && checkSlot('r2')
}

export const pendingNeverNegative = () => {
  if (!bucket) return true
  return bucket.pendingP1 >= 0 && bucket.pendingP2 >= 0
}
