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

export interface ServerEffectiveOptions {
  readonly visibility?: string
  readonly expiration?: string
  readonly expiresAt?: string | null
  readonly expiryAction?: string
  readonly profileId?: string | null
  readonly folderId?: string | null
  readonly tagIds?: readonly string[]
  readonly hasPassword?: boolean
}

function toHex(bytes: Uint8Array): string {
  let out = ''
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0')
  return out
}

const MD5_SHIFTS = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5,
  9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11,
  16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15,
  21,
]
const MD5_K = Array.from(
  { length: 64 },
  (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0
)

/** Standard RFC 1321 MD5 hex digest for verifying S3 single-part ETags on resume. */
export function md5Hex(input: Uint8Array): string {
  const bitLen = input.length * 8
  const paddedLen = (Math.floor((input.length + 8) / 64) + 1) * 64
  const buf = new Uint8Array(paddedLen)
  buf.set(input)
  buf[input.length] = 0x80
  const view = new DataView(buf.buffer)
  view.setUint32(paddedLen - 8, bitLen >>> 0, true)
  view.setUint32(paddedLen - 4, Math.floor(bitLen / 0x100000000) >>> 0, true)

  let a0 = 0x67452301
  let b0 = 0xefcdab89
  let c0 = 0x98badcfe
  let d0 = 0x10325476

  for (let offset = 0; offset < paddedLen; offset += 64) {
    let a = a0
    let b = b0
    let c = c0
    let d = d0
    for (let i = 0; i < 64; i++) {
      let f: number
      let g: number
      if (i < 16) {
        f = (b & c) | (~b & d)
        g = i
      } else if (i < 32) {
        f = (d & b) | (~d & c)
        g = (5 * i + 1) & 15
      } else if (i < 48) {
        f = b ^ c ^ d
        g = (3 * i + 5) & 15
      } else {
        f = c ^ (b | ~d)
        g = (7 * i) & 15
      }
      const m = view.getUint32(offset + g * 4, true)
      const sum = (a + f + MD5_K[i]! + m) >>> 0
      const s = MD5_SHIFTS[i]!
      const rotated = ((sum << s) | (sum >>> (32 - s))) >>> 0
      a = d
      d = c
      c = b
      b = (b + rotated) >>> 0
    }
    a0 = (a0 + a) >>> 0
    b0 = (b0 + b) >>> 0
    c0 = (c0 + c) >>> 0
    d0 = (d0 + d) >>> 0
  }

  const out = new Uint8Array(16)
  const outView = new DataView(out.buffer)
  outView.setUint32(0, a0, true)
  outView.setUint32(4, b0, true)
  outView.setUint32(8, c0, true)
  outView.setUint32(12, d0, true)
  return toHex(out)
}

export async function sha256Hex(bytes: Uint8Array): Promise<string | null> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return null
  try {
    const buffer = new ArrayBuffer(bytes.byteLength)
    new Uint8Array(buffer).set(bytes)
    const hash = await crypto.subtle.digest('SHA-256', buffer)
    return toHex(new Uint8Array(hash))
  } catch {
    return null
  }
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
    const actual = await sha256Hex(bytes)
    return actual !== null && actual === part.sha256.toLowerCase()
  }
  const stripped = part.ETag.replace(/^"|"$/g, '')
  if (/^[a-f0-9]{64}$/i.test(stripped)) {
    const actual = await sha256Hex(bytes)
    return actual !== null && actual === stripped.toLowerCase()
  }
  if (/^[a-f0-9]{32}$/i.test(stripped)) {
    return md5Hex(bytes) === stripped.toLowerCase()
  }
  return false
}

/** Simple deterministic 64-bit FNV-1a fallback when SubtleCrypto is absent (HTTP origins). */
function fallbackHash(data: Uint8Array): string {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < data.length; i++) {
    const b = data[i]!
    h1 = Math.imul(h1 ^ b, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ ((b + i) & 0xff), 0x01000193) >>> 0
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`
}

async function digestBytes(bytes: Uint8Array): Promise<string> {
  const sha = await sha256Hex(bytes)
  return sha ?? fallbackHash(bytes)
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
  return digestBytes(combined)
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
  if (options.expiresAt && Number.isNaN(options.expiresAt.getTime()))
    return null
  return JSON.stringify({
    profileId: options.profileId ?? null,
    folderId: options.folderId ?? null,
    visibility: options.visibility,
    expiration: options.expiration ?? null,
    expiresAt: options.expiresAt
      ? options.expiresAt.toISOString()
      : (options.expiresAt ?? null),
    expiryAction: options.expiryAction ?? null,
    tagIds: options.tagIds ? [...new Set(options.tagIds)].sort() : null,
  })
}

/**
 * Verifies the server's snapshotted effective options on a saved chunk session
 * still match the caller's requested options before reusing it across reloads.
 */
export function effectiveOptionsMatch(
  options: UploadOptions,
  server: ServerEffectiveOptions | undefined
): boolean {
  if (!server || server.hasPassword || options.password) return false
  if (
    options.visibility === undefined ||
    server.visibility !== options.visibility
  )
    return false
  if (
    options.folderId !== undefined &&
    (server.folderId ?? null) !== (options.folderId ?? null)
  )
    return false
  if (
    options.profileId !== undefined &&
    (server.profileId ?? null) !== (options.profileId ?? null)
  )
    return false
  if (
    options.expiration !== undefined &&
    server.expiration !== options.expiration
  )
    return false
  if (
    options.expiryAction !== undefined &&
    server.expiryAction !== options.expiryAction
  )
    return false
  if (options.expiresAt !== undefined) {
    if (options.expiresAt && Number.isNaN(options.expiresAt.getTime()))
      return false
    const wanted = options.expiresAt ? options.expiresAt.toISOString() : null
    if ((server.expiresAt ?? null) !== wanted) return false
  }
  if (options.tagIds !== undefined) {
    const wanted = [...new Set(options.tagIds)].sort()
    const actual = [...new Set(server.tagIds ?? [])].sort()
    if (
      wanted.length !== actual.length ||
      wanted.some((id, idx) => id !== actual[idx])
    )
      return false
  }
  return true
}

function readAll(accountId: string): SavedResumeSession[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${accountId}`)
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
        Number.isFinite(entry.partSize) &&
        entry.partSize > 0 &&
        typeof entry.expiresAt === 'number' &&
        Number.isFinite(entry.expiresAt) &&
        entry.expiresAt > now
    )
  } catch {
    return []
  }
}

function writeAll(accountId: string, entries: SavedResumeSession[]) {
  if (typeof window === 'undefined') return
  try {
    const bounded = entries.slice(-MAX_ENTRIES)
    if (!bounded.length) {
      window.localStorage.removeItem(`${STORAGE_PREFIX}${accountId}`)
      return
    }
    window.localStorage.setItem(
      `${STORAGE_PREFIX}${accountId}`,
      JSON.stringify(bounded)
    )
  } catch {
    /* Private windows or full storage simply skip cross-reload resume. */
  }
}

export function rememberResumeSession(
  accountId: string | null | undefined,
  session: SavedResumeSession
) {
  if (!accountId || typeof window === 'undefined') return
  const filtered = readAll(accountId).filter(
    (entry) =>
      entry.uploadId !== session.uploadId &&
      !(
        entry.fingerprint === session.fingerprint &&
        entry.optionsDigest === session.optionsDigest
      )
  )
  if (
    Number.isFinite(session.partSize) &&
    session.partSize > 0 &&
    Number.isFinite(session.expiresAt) &&
    session.expiresAt > Date.now()
  ) {
    filtered.push(session)
  }
  writeAll(accountId, filtered)
}

export function lookupResumeSession(
  accountId: string | null | undefined,
  fingerprint: string,
  optionsDigest: string
): SavedResumeSession | null {
  if (!accountId) return null
  return (
    readAll(accountId).find(
      (entry) =>
        entry.fingerprint === fingerprint &&
        entry.optionsDigest === optionsDigest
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
  if (!accountId || typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(`${STORAGE_PREFIX}${accountId}`)
  } catch {
    /* Ignore storage access denials. */
  }
}
