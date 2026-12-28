import type { UploadOptions } from './client'

const STORAGE_PREFIX = 'flare:upload-resume:v1:'
const MAX_ENTRIES = 50
const SAMPLE_BYTES = 64 * 1024

export interface SavedResumeSession {
  readonly fingerprint: string
  readonly optionsDigest: string
  readonly uploadId: string
  readonly partSize: number
  readonly expiresAt: number
}

function toHex(bytes: Uint8Array): string {
  let out = ''
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0')
  return out
}

const MD5_SHIFTS = [
  [7, 12, 17, 22],
  [5, 9, 14, 20],
  [4, 11, 16, 23],
  [6, 10, 15, 21],
] as const
const MD5_K = Array.from(
  { length: 64 },
  (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0
)

function padBlocks(input: Uint8Array, littleEndian: boolean) {
  const padded = new Uint8Array(Math.ceil((input.length + 9) / 64) * 64)
  padded.set(input)
  padded[input.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setBigUint64(padded.length - 8, BigInt(input.length) * 8n, littleEndian)
  return { padded, view }
}

function wordsToHex(words: number[], littleEndian: boolean): string {
  const out = new Uint8Array(words.length * 4)
  const view = new DataView(out.buffer)
  words.forEach((word, i) => view.setUint32(i * 4, word, littleEndian))
  return toHex(out)
}

/** Standard RFC 1321 MD5 hex digest for verifying S3 single-part ETags on resume. */
export function md5Hex(input: Uint8Array): string {
  const { padded, view } = padBlocks(input, true)
  const state = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476]

  for (let offset = 0; offset < padded.length; offset += 64) {
    let [a, b, c, d] = state
    for (let i = 0; i < 64; i++) {
      const round = i >> 4
      const f =
        round === 0
          ? (b & c) | (~b & d)
          : round === 1
            ? (d & b) | (~d & c)
            : round === 2
              ? b ^ c ^ d
              : c ^ (b | ~d)
      const g = [i, 5 * i + 1, 3 * i + 5, 7 * i][round] & 15
      const sum =
        (a + f + MD5_K[i] + view.getUint32(offset + g * 4, true)) >>> 0
      const s = MD5_SHIFTS[round][i & 3]
      a = d
      d = c
      c = b
      b = (b + (((sum << s) | (sum >>> (32 - s))) >>> 0)) >>> 0
    }
    state[0] = (state[0] + a) >>> 0
    state[1] = (state[1] + b) >>> 0
    state[2] = (state[2] + c) >>> 0
    state[3] = (state[3] + d) >>> 0
  }

  return wordsToHex(state, true)
}

const PRIMES: number[] = []
for (let n = 2; PRIMES.length < 64; n++)
  if (PRIMES.every((prime) => n % prime)) PRIMES.push(n)
const fraction = (value: number) => ((value % 1) * 0x100000000) | 0
const SHA256_K = PRIMES.map((prime) => fraction(Math.cbrt(prime)))
const rotr = (value: number, bits: number) =>
  (value >>> bits) | (value << (32 - bits))

/** FIPS 180-4 SHA-256, for plain HTTP, where browsers have no SubtleCrypto. */
async function sha256(input: Uint8Array): Promise<string> {
  const { padded, view } = padBlocks(input, false)
  const hash = PRIMES.slice(0, 8).map((prime) => fraction(Math.sqrt(prime)))
  const w = new Int32Array(64)
  for (let offset = 0; offset < padded.length; offset += 64) {
    // Parts can be 64 MiB: let the page respond after every MiB.
    if (offset && offset % 1048576 === 0)
      await new Promise((resolve) => setTimeout(resolve))
    let [a, b, c, d, e, f, g, h] = hash
    for (let i = 0; i < 64; i++) {
      if (i < 16) w[i] = view.getInt32(offset + i * 4)
      else {
        const x = w[i - 15]
        const y = w[i - 2]
        w[i] =
          w[i - 16] +
          w[i - 7] +
          (rotr(x, 7) ^ rotr(x, 18) ^ (x >>> 3)) +
          (rotr(y, 17) ^ rotr(y, 19) ^ (y >>> 10))
      }
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const t = (h + s1 + ((e & f) ^ (~e & g)) + SHA256_K[i] + w[i]) | 0
      h = g
      g = f
      f = e
      e = (d + t) | 0
      d = c
      c = b
      b = a
      a = (t + s0 + ((b & c) ^ (b & d) ^ (c & d))) | 0
    }
    hash[0] = (hash[0] + a) | 0
    hash[1] = (hash[1] + b) | 0
    hash[2] = (hash[2] + c) | 0
    hash[3] = (hash[3] + d) | 0
    hash[4] = (hash[4] + e) | 0
    hash[5] = (hash[5] + f) | 0
    hash[6] = (hash[6] + g) | 0
    hash[7] = (hash[7] + h) | 0
  }
  return wordsToHex(hash, false)
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  if (!crypto.subtle) return sha256(bytes)
  const buffer = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(buffer).set(bytes)
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', buffer)))
}

/**
 * Cryptographically verifies that a server-reported uploaded part matches the
 * exact bytes of the currently selected file slice before cross-reload resume
 * skips re-uploading it. Fails closed if the part cannot be verified.
 */
export async function verifyResumedPart(
  chunk: Blob,
  part: {
    readonly ETag: string
    readonly size: number
    readonly sha256?: string
  }
): Promise<boolean> {
  if (chunk.size !== part.size) return false
  const bytes = new Uint8Array(await chunk.arrayBuffer())
  if (part.sha256 && /^[a-f0-9]{64}$/i.test(part.sha256)) {
    return (await sha256Hex(bytes)) === part.sha256.toLowerCase()
  }
  const stripped = part.ETag.replace(/^"|"$/g, '')
  if (/^[a-f0-9]{64}$/i.test(stripped)) {
    return (await sha256Hex(bytes)) === stripped.toLowerCase()
  }
  if (/^[a-f0-9]{32}$/i.test(stripped)) {
    return md5Hex(bytes) === stripped.toLowerCase()
  }
  return false
}

/**
 * Computes a fast lookup key for a file using its name, size, modified
 * timestamp, and the first + last 64 KiB of its bytes. This key only locates a
 * candidate saved session; `inspectChunkSession` cryptographically verifies
 * every reused or completed part against the selected file via
 * `verifyResumedPart` before skipping any bytes or returning a completed file.
 */
export async function fingerprintFile(file: File): Promise<string> {
  const headSlice = file.slice(0, Math.min(SAMPLE_BYTES, file.size))
  const tailStart = Math.max(SAMPLE_BYTES, file.size - SAMPLE_BYTES)
  const tailSlice =
    file.size > SAMPLE_BYTES ? file.slice(tailStart, file.size) : null

  const [headBuf, tailBuf] = await Promise.all([
    headSlice.arrayBuffer(),
    tailSlice ? tailSlice.arrayBuffer() : Promise.resolve(new ArrayBuffer(0)),
  ])
  const meta = new TextEncoder().encode(
    `${file.name}\0${file.size}\0${file.lastModified}\0`
  )
  const combined = new Uint8Array(
    meta.byteLength + headBuf.byteLength + tailBuf.byteLength
  )
  combined.set(meta, 0)
  combined.set(new Uint8Array(headBuf), meta.byteLength)
  combined.set(new Uint8Array(tailBuf), meta.byteLength + headBuf.byteLength)
  return sha256Hex(combined)
}

/**
 * Deterministic digest of explicit, non-secret upload options so a resumed
 * session is only reused when its destination and sharing choices match.
 * Password-protected uploads and calls with unresolved visibility (e.g.
 * implicit global drops that rely on a mutable server Default) never reuse
 * cross-reload sessions automatically.
 */
export function resumeOptionsDigest(options: UploadOptions): string | null {
  if (options.password) return null
  if (options.visibility === undefined) return null
  // Null means none and an omitted option means the saved one, so they differ.
  return JSON.stringify({
    profileId: options.profileId,
    folderId: options.folderId,
    visibility: options.visibility,
    expiration: options.expiration,
    expiresAt: options.expiresAt,
    expiryAction: options.expiryAction,
    tagIds: options.tagIds && [...new Set(options.tagIds)].sort(),
  })
}

const storageKey = (accountId: string) => `${STORAGE_PREFIX}${accountId}`

const matchesSession = (
  entry: SavedResumeSession,
  fingerprint: string,
  optionsDigest: string
) => entry.fingerprint === fingerprint && entry.optionsDigest === optionsDigest

function readAll(accountId: string): SavedResumeSession[] {
  try {
    const raw = window.localStorage.getItem(storageKey(accountId))
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const now = Date.now()
    return parsed.filter(
      (entry): entry is SavedResumeSession =>
        typeof entry === 'object' &&
        entry !== null &&
        typeof entry.fingerprint === 'string' &&
        typeof entry.optionsDigest === 'string' &&
        typeof entry.uploadId === 'string' &&
        typeof entry.partSize === 'number' &&
        typeof entry.expiresAt === 'number' &&
        entry.expiresAt > now
    )
  } catch {
    return []
  }
}

function writeAll(accountId: string, entries: SavedResumeSession[]) {
  try {
    const bounded = entries.slice(-MAX_ENTRIES)
    if (!bounded.length) {
      window.localStorage.removeItem(storageKey(accountId))
      return
    }
    window.localStorage.setItem(storageKey(accountId), JSON.stringify(bounded))
  } catch {
    /* Private windows or full storage simply skip cross-reload resume. */
  }
}

export function rememberResumeSession(
  accountId: string | null | undefined,
  session: SavedResumeSession
) {
  if (!accountId) return
  const filtered = readAll(accountId).filter(
    (entry) =>
      entry.uploadId !== session.uploadId &&
      !matchesSession(entry, session.fingerprint, session.optionsDigest)
  )
  filtered.push(session)
  writeAll(accountId, filtered)
}

export function lookupResumeSession(
  accountId: string | null | undefined,
  fingerprint: string,
  optionsDigest: string
): SavedResumeSession | null {
  if (!accountId) return null
  return (
    readAll(accountId).find((entry) =>
      matchesSession(entry, fingerprint, optionsDigest)
    ) ?? null
  )
}

export function forgetResumeSession(
  accountId: string | null | undefined,
  uploadId: string
) {
  if (!accountId) return
  const existing = readAll(accountId)
  const next = existing.filter((entry) => entry.uploadId !== uploadId)
  if (next.length !== existing.length) writeAll(accountId, next)
}

export function clearAccountResumeSessions(
  accountId: string | null | undefined
) {
  if (accountId) writeAll(accountId, [])
}
