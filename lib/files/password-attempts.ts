import {
  type ScryptOptions,
  createHmac,
  randomBytes,
  scrypt,
} from 'node:crypto'

/**
 * Incorrect file passwords per window. Only distinct wrong passwords count:
 * guessing needs new candidates, while a visitor retrying the same typo, a
 * page that checks a submitted password twice, or a media player repeating a
 * range request with it should not lock anyone out.
 */
export const FILE_PASSWORD_ATTEMPTS = {
  windowMs: 15 * 60_000,
  /** One client address guessing at one file. */
  perRequester: 10,
  /** Everyone guessing at one file, which bounds rotating addresses. */
  perFile: 100,
} as const

/** Correct passwords are remembered briefly so media ranges skip bcrypt. */
const VERIFIED_TTL_MS = 10 * 60_000
const MAX_VERIFIED = 1_000
/**
 * Counters per client address can be evicted when their table is full, which
 * only resets that address. Live counters per file never are: they bound
 * guessing from rotating addresses, so a full table pauses checks for new
 * files instead of forgetting one.
 */
const MAX_FILE_BUCKETS = 10_000
const MAX_REQUESTER_BUCKETS = 10_000

type Bucket = {
  resetAt: number
  failures: Set<string>
  /** Checks admitted but still comparing, by attempt, with a count of copies. */
  pending: Map<string, number>
}
type State = {
  key: Buffer
  files: Map<string, Bucket>
  requesters: Map<string, Bucket>
  verified: Map<string, number>
}

// One process-wide state, whichever route bundle loads this module first.
const stateKey = Symbol.for('flare.files.password-attempts')
const processState = globalThis as typeof globalThis & {
  [key: symbol]: unknown
}
const state = (processState[stateKey] ??= {
  key: randomBytes(32),
  verified: new Map(),
}) as State
// A process can keep state created by an earlier module version (dev reloads).
state.files ??= new Map()
state.requesters ??= new Map()

// A keyed digest of a non-secret value, such as a client address, so the
// value itself is never kept in the maps below.
function digest(label: string, value: string) {
  return createHmac('sha256', state.key)
    .update(`${label}\0${value}`)
    .digest('base64url')
}

// Submitted passwords and stored hashes go only through a memory-hard KDF,
// never a fast hash. These parameters take about 2 ms, far less than the
// bcrypt check they save; `salt` comes from non-secret context.
const PASSWORD_KDF: ScryptOptions = { N: 1024, r: 8, p: 1 }

function kdf(secret: string, salt: string) {
  return new Promise<string>((resolve, reject) =>
    scrypt(secret, Buffer.from(salt), 32, PASSWORD_KDF, (error, key) =>
      error ? reject(error) : resolve(key.toString('base64url'))
    )
  )
}

const requesterKey = (fileId: string, requester: string) =>
  `${fileId}:${digest('requester', requester)}`

type Scope = {
  table: Map<string, Bucket>
  key: string
  limit: number
}

function liveBucket({ table, key }: Scope, now: number) {
  const bucket = table.get(key)
  if (bucket && bucket.resetAt <= now) {
    table.delete(key)
    return undefined
  }
  return bucket
}

/** Whether `table` has room for one more counter, evicting if it may. */
function makeRoom(table: Map<string, Bucket>, now: number) {
  const max = table === state.files ? MAX_FILE_BUCKETS : MAX_REQUESTER_BUCKETS
  if (table.size < max) return true
  for (const [key, bucket] of table)
    if (bucket.resetAt <= now) table.delete(key)
  if (table.size < max) return true
  if (table === state.files) return false
  // Oldest windows go first; they are also the closest to expiring.
  for (const key of table.keys()) {
    if (table.size < max) break
    table.delete(key)
  }
  return true
}

function ensureBucket(scope: Scope, now: number) {
  let bucket = liveBucket(scope, now)
  if (!bucket) {
    if (!makeRoom(scope.table, now)) return undefined
    bucket = {
      resetAt: now + FILE_PASSWORD_ATTEMPTS.windowMs,
      failures: new Set(),
      pending: new Map(),
    }
    scope.table.set(scope.key, bucket)
  }
  return bucket
}

// The file's own counter comes first, so a full file table refuses a check
// before anything is recorded for it.
function scopes(fileId: string, requester: string | null) {
  const list: Scope[] = [
    {
      table: state.files,
      key: fileId,
      limit: FILE_PASSWORD_ATTEMPTS.perFile,
    },
  ]
  if (requester)
    list.push({
      table: state.requesters,
      key: requesterKey(fileId, requester),
      limit: FILE_PASSWORD_ATTEMPTS.perRequester,
    })
  return list
}

/** When the oldest live file counter expires, freeing room for another. */
function fileTableRoomAt(now: number) {
  let resetAt = Infinity
  for (const bucket of state.files.values())
    if (bucket.resetAt > now) resetAt = Math.min(resetAt, bucket.resetAt)
  return resetAt === Infinity ? now + 1000 : resetAt
}

function retryAfter(resetAt: number, now: number) {
  return { retryAfterSeconds: Math.max(1, Math.ceil((resetAt - now) / 1000)) }
}

/**
 * Whether new password checks for this file are paused. `requester` is the
 * client address; without one, only the per-file budget applies.
 */
export function filePasswordBlock(
  fileId: string,
  requester: string | null,
  now = Date.now()
): { retryAfterSeconds: number } | null {
  let resetAt = 0
  for (const scope of scopes(fileId, requester)) {
    const bucket = liveBucket(scope, now)
    if (bucket && bucket.failures.size >= scope.limit)
      resetAt = Math.max(resetAt, bucket.resetAt)
  }
  return resetAt ? retryAfter(resetAt, now) : null
}

/** Identifies one submitted password for one file, without keeping it. */
export function filePasswordAttempt(fileId: string, password: string) {
  return kdf(password, digest('attempt', fileId))
}

export type FilePasswordAdmission =
  | { admitted: false; retryAfterSeconds: number }
  | { admitted: true; settle(correct: boolean, at?: number): void }

/**
 * Admit one password comparison. A full window pauses every check, even the
 * right password. Checks still comparing count against the allowance, so a
 * burst of different guesses can't all start before any of them has failed;
 * concurrent copies of one password count once. Call `settle` exactly once.
 */
export function admitFilePasswordAttempt(
  fileId: string,
  requester: string | null,
  attempt: string,
  now = Date.now()
): FilePasswordAdmission {
  const limits = scopes(fileId, requester)
  let resetAt = 0
  for (const scope of limits) {
    const bucket = liveBucket(scope, now)
    if (!bucket) continue
    let used = bucket.failures.size
    for (const pending of bucket.pending.keys())
      if (!bucket.failures.has(pending)) used++
    const known = bucket.failures.has(attempt) || bucket.pending.has(attempt)
    if (bucket.failures.size >= scope.limit || (!known && used >= scope.limit))
      resetAt = Math.max(resetAt, bucket.resetAt)
  }
  if (resetAt) return { admitted: false, ...retryAfter(resetAt, now) }

  const admittedBuckets: { scope: Scope; bucket: Bucket }[] = []
  for (const scope of limits) {
    const bucket = ensureBucket(scope, now)
    if (!bucket)
      return { admitted: false, ...retryAfter(fileTableRoomAt(now), now) }
    admittedBuckets.push({ scope, bucket })
  }
  for (const { bucket } of admittedBuckets) {
    bucket.pending.set(attempt, (bucket.pending.get(attempt) ?? 0) + 1)
  }
  let settled = false
  return {
    admitted: true,
    settle(correct, at = Date.now()) {
      if (settled) return
      settled = true
      for (const { scope, bucket } of admittedBuckets) {
        const remaining = (bucket.pending.get(attempt) ?? 1) - 1
        if (remaining > 0) bucket.pending.set(attempt, remaining)
        else bucket.pending.delete(attempt)
        if (!correct) {
          const live = ensureBucket(scope, at)
          if (live && live.failures.size < scope.limit)
            live.failures.add(attempt)
        }
      }
      if (correct) clearFilePasswordFailures(fileId, requester)
    },
  }
}

/** A correct password clears that client's own failures, not the file's. */
export function clearFilePasswordFailures(
  fileId: string,
  requester: string | null
) {
  if (!requester) return
  const key = requesterKey(fileId, requester)
  const bucket = state.requesters.get(key)
  if (!bucket) return
  bucket.failures.clear()
  if (bucket.pending.size === 0) state.requesters.delete(key)
}

// The stored hash is part of the key, so changing or removing the file's
// password stops earlier verifications from matching. So is the client
// address: a remembered success must not answer guesses from anyone else.
export function verifiedFilePasswordKey(
  fileId: string,
  hash: string,
  password: string,
  requester: string | null
) {
  return kdf(
    `${password}\0${hash}`,
    digest('verified', `${fileId}\0${requester ?? ''}`)
  )
}

export function isVerifiedFilePassword(key: string, now = Date.now()) {
  const expiresAt = state.verified.get(key)
  if (expiresAt === undefined) return false
  if (expiresAt > now) return true
  state.verified.delete(key)
  return false
}

export function rememberVerifiedFilePassword(key: string, now = Date.now()) {
  state.verified.delete(key)
  state.verified.set(key, now + VERIFIED_TTL_MS)
  for (const oldest of state.verified.keys()) {
    if (state.verified.size <= MAX_VERIFIED) break
    state.verified.delete(oldest)
  }
}
