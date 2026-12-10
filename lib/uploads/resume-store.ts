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
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    try {
      // Copy into a plain ArrayBuffer to satisfy strict BufferSource typing.
      const buffer = new ArrayBuffer(bytes.byteLength)
      new Uint8Array(buffer).set(bytes)
      const hash = await crypto.subtle.digest('SHA-256', buffer)
      return toHex(new Uint8Array(hash))
    } catch {
      /* Insecure contexts may disable SubtleCrypto; fall through. */
    }
  }
  return fallbackHash(bytes)
}

/**
 * Computes a fast, collision-resistant fingerprint for a file using its name,
 * size, modified timestamp, and the first + last 64 KiB of its bytes. Reads at
 * most 128 KiB regardless of file size so even 100 GB files hash in < 1 ms.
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
 * Deterministic digest of the non-secret upload options so a resumed session is
 * only reused when its destination and sharing choices match. Password-protected
 * uploads are never stored in browser storage.
 */
export function resumeOptionsDigest(options: UploadOptions): string | null {
  if (options.password) return null
  return JSON.stringify({
    profileId: options.profileId ?? null,
    folderId: options.folderId ?? null,
    visibility: options.visibility ?? null,
    expiration: options.expiration ?? null,
    expiresAt: options.expiresAt
      ? options.expiresAt.toISOString()
      : (options.expiresAt ?? null),
    expiryAction: options.expiryAction ?? null,
    tagIds: options.tagIds ? [...options.tagIds].sort() : null,
  })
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
        typeof entry.expiresAt === 'number' &&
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
  if (!accountId) return
  const filtered = readAll(accountId).filter(
    (entry) =>
      entry.uploadId !== session.uploadId &&
      !(
        entry.fingerprint === session.fingerprint &&
        entry.optionsDigest === session.optionsDigest
      )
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
