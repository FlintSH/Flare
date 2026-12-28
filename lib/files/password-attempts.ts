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
  /** Counted passwords, each with how many checks of it still run. */
  failures: Map<string, number>
  /** Comparisons of a file's counted passwords that run or found them wrong. */
  comparisons: Map<string, Promise<boolean>>
}

const state = {
  key: randomBytes(32),
  files: new Map<string, Bucket>(),
  requesters: new Map<string, Bucket>(),
  verified: new Map<string, number>(),
}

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
      failures: new Map(),
      comparisons: new Map(),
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

/**
 * Identifies one submitted password for one file, without keeping it. The
 * stored hash is part of it, so a password that was wrong is compared again
 * once the file has a new one.
 */
export function filePasswordAttempt(
  fileId: string,
  hash: string,
  password: string
) {
  return kdf(`${password}\0${hash}`, digest('attempt', fileId))
}

export type FilePasswordAdmission =
  | { admitted: false; retryAfterSeconds: number }
  | {
      admitted: true
      /**
       * Runs `check` once per wrong password and window. Repeats don't count as
       * another attempt, so nothing else would limit the work they cause.
       */
      compare(check: () => Promise<boolean>): Promise<boolean>
      settle(correct: boolean): void
    }

/**
 * Admit one password comparison. A full window pauses every new password, even
 * the right one. Each counts as wrong until `settle` says otherwise, so a burst
 * of different guesses can't all start before any of them has failed;
 * concurrent copies of one password count once.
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
    if (
      bucket &&
      bucket.failures.size >= scope.limit &&
      !bucket.failures.has(attempt)
    )
      resetAt = Math.max(resetAt, bucket.resetAt)
  }
  if (resetAt) return { admitted: false, ...retryAfter(resetAt, now) }

  const counted: Bucket[] = []
  for (const scope of limits) {
    const bucket = ensureBucket(scope, now)
    if (!bucket)
      return { admitted: false, ...retryAfter(fileTableRoomAt(now), now) }
    const { failures } = bucket
    failures.set(attempt, (failures.get(attempt) ?? 0) + 1)
    counted.push(bucket)
  }
  const [{ comparisons }] = counted
  return {
    admitted: true,
    compare(check) {
      const comparison = comparisons.get(attempt) ?? check()
      comparisons.set(attempt, comparison)
      return comparison
    },
    settle(correct) {
      for (const { failures } of counted) {
        const running = failures.get(attempt)
        if (running) failures.set(attempt, running - 1)
      }
      if (!correct) return
      comparisons.delete(attempt)
      state.files.get(fileId)?.failures.delete(attempt)
      clearFilePasswordFailures(fileId, requester)
    },
  }
}

/**
 * A correct password clears that client's own failures, not the file's. Checks
 * that still run stay counted.
 */
export function clearFilePasswordFailures(
  fileId: string,
  requester: string | null
) {
  if (!requester) return
  const key = requesterKey(fileId, requester)
  const failures = state.requesters.get(key)?.failures
  if (!failures) return
  for (const [attempt, running] of failures)
    if (!running) failures.delete(attempt)
  if (!failures.size) state.requesters.delete(key)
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
