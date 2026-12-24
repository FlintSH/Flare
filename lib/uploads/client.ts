import { OVER_SIZE_LIMIT, TYPE_MISMATCH } from './refusals'
import { type UploadResponse, parseUploadResponse } from './response'
import {
  type ServerEffectiveOptions,
  effectiveOptionsMatch,
  fingerprintFile,
  forgetResumeSession,
  lookupResumeSession,
  rememberResumeSession,
  resumeOptionsDigest,
  verifyResumedPart,
} from './resume-store'
import type { UploadProfileOptions } from './schema'

export type { UploadResponse }

export const WHOLE_FILE_MAX_BYTES = 10 * 1024 * 1024
export const MIN_PART_BYTES = 5 * 1024 * 1024
export const MAX_UPLOAD_PARTS = 10_000
const DEFAULT_PROXY_MAX_PART_BYTES = 64 * 1024 * 1024
const DEFAULT_PART_CONCURRENCY = 6
const MULTIPART_LIMIT_ERROR =
  'This file is too large for the current upload part limit.'

class S3FallbackNeedsSmallerPartsError extends Error {
  constructor() {
    super('S3 fallback requires smaller proxy-compatible parts')
    this.name = 'S3FallbackNeedsSmallerPartsError'
  }
}

const NETWORK_ERROR = 'Network error occurred'
/** Flare answers 413 with its own message, so a bare 413 comes from a proxy. */
const REQUEST_TOO_LARGE =
  'The upload is larger than the server’s request size limit. Ask your administrator to raise it.'
const JSON_HEADERS = { 'Content-Type': 'application/json' }

/**
 * Tab-level transport hints discovered from live responses so subsequent files
 * skip doomed probes (e.g. an S3 bucket without CORS, or a reverse proxy with
 * a small body ceiling).
 */
let directS3Blocked = false
let proxyPartCeiling: number | null = null

/** Resets discovered transport hints; exported for unit tests. */
export function resetUploadTransportHints() {
  directS3Blocked = false
  proxyPartCeiling = null
}

export type UploadOptions = {
  /** Omitted: the account's default profile. Null: no profile. */
  profileId?: string | null
  folderId?: string | null
  visibility?: 'PUBLIC' | 'PRIVATE'
  password?: string
  /**
   * A time after the upload, which the server counts from when the file
   * arrives. Omitted: the profile's. `expiresAt` takes precedence.
   */
  expiration?: Exclude<UploadProfileOptions['expiration'], undefined>
  /** Omitted: the profile's expiration. Null: no expiration. */
  expiresAt?: Date | null
  expiryAction?: 'DELETE' | 'SET_PRIVATE'
  /** Omitted: the profile's tags. Empty: none. */
  tagIds?: readonly string[]
}

export type UploadedPartRecord = {
  readonly ETag: string
  readonly size: number
}

/**
 * In-progress chunked upload state kept across pauses and transient retries so
 * resuming sends only the remaining parts.
 */
export type ChunkResumeState = {
  readonly uploadId: string
  readonly partSize: number
  readonly storageProvider?: 'local' | 's3'
  readonly maxPartSize?: number
  readonly directMaxPartSize?: number
  readonly expiresAt?: number
  readonly parts: Map<number, UploadedPartRecord>
}

export type UploadTransferOptions = {
  /** Existing session to resume instead of starting a new one. */
  resume?: ChunkResumeState | null
  /** Called as soon as a chunk session is initialized or resumed, so pauses preserve it. */
  onSession?: (session: ChunkResumeState, resumed: boolean) => void
  /** Signed-in account ID for cross-reload resume persistence; omitted skips browser storage. */
  accountId?: string | null
  /** Parallel part streams for a chunked upload (default 6). */
  partConcurrency?: number
  /** Paired notifications for each request waiting in backoff. */
  onBackoff?: (waiting: boolean) => void
  /** Automatic retries per transient part/completion failure (default 0 unless enabled by caller). */
  maxRetries?: number
  /** Base backoff delay in ms for retries (default 500). */
  retryBaseMs?: number
  /** Whether to try direct-to-S3 presigned part uploads when S3 storage is active (default true). */
  allowDirectS3?: boolean
}

/** Bytes of the file sent so far. */
type Progress = (uploaded: number) => void

/** Why an upload stopped when someone cancelled it, rather than a failure. */
export function uploadCancelled() {
  return new DOMException('Upload cancelled', 'AbortError')
}

export const isUploadCancelled = (error: unknown) =>
  error instanceof DOMException && error.name === 'AbortError'

/** Why an upload stopped when someone paused it (or went offline); its parts stay alive. */
export function uploadPaused() {
  return new DOMException('Upload paused', 'UploadPausedError')
}

export const isUploadPaused = (error: unknown) =>
  error instanceof DOMException && error.name === 'UploadPausedError'

/** A refusal from the server, with its status, as opposed to a lost connection. */
export class UploadFailure extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Seconds from a Retry-After header when the server supplied one. */
    readonly retryAfterSeconds?: number
  ) {
    super(message)
    this.name = 'UploadFailure'
  }
}

/**
 * Whether a failure would happen to every file after it too: a lost
 * connection, a sign-in or role problem, too many requests, a full quota, a
 * server error. A refusal of one file, such as its name or type, doesn't stop
 * the rest.
 */
export function stopsEveryUpload(error: unknown) {
  if (!(error instanceof UploadFailure)) return true
  const { status, message } = error
  return (
    status === 401 ||
    status === 403 ||
    status === 429 ||
    status >= 500 ||
    (status === 413 && /quota/i.test(message))
  )
}

/**
 * Whether Flare refused this file for something sending it again can't
 * change: contents that don't match its type, or a size over the per-file
 * limit. Any other 413, such as a proxy's, can be fixed by an administrator.
 */
export function refusedForGood(error: unknown) {
  if (!(error instanceof UploadFailure) || stopsEveryUpload(error)) return false
  if (error.status === 413) return error.message === OVER_SIZE_LIMIT
  return error.status === 400 && error.message.startsWith(TYPE_MISMATCH)
}

/** Whether a failed request is safe and worthwhile to retry automatically. */
function isTransientError(error: unknown): boolean {
  if (isUploadCancelled(error) || isUploadPaused(error)) return false
  if (!(error instanceof UploadFailure)) return true
  const { status } = error
  return (
    status === 408 ||
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504
  )
}

/**
 * Chooses a part size that maximizes throughput while staying strictly under
 * the 10,000-part multipart ceiling (supporting files from > 10 MiB up to 5 TiB+)
 * and respecting any discovered transport ceiling. Throws a 413 UploadFailure
 * upfront if the file cannot fit within 10,000 parts under `maxPartBytes`.
 */
export function choosePartSize(
  fileSize: number,
  maxPartBytes = DEFAULT_PROXY_MAX_PART_BYTES
): number {
  const MiB = 1024 * 1024
  let target: number
  if (fileSize <= 100 * MiB) target = 5 * MiB
  else if (fileSize <= 1024 * MiB) target = 8 * MiB
  else if (fileSize <= 10 * 1024 * MiB) target = 16 * MiB
  else if (fileSize <= 100 * 1024 * MiB) target = 32 * MiB
  else if (fileSize <= 600 * 1024 * MiB) target = 64 * MiB
  else target = Math.ceil(fileSize / 9500 / MiB) * MiB

  const ceiling = Math.max(MIN_PART_BYTES, maxPartBytes)
  const minForParts = Math.ceil(fileSize / MAX_UPLOAD_PARTS / MiB) * MiB
  if (
    minForParts > ceiling ||
    Math.ceil(fileSize / ceiling) > MAX_UPLOAD_PARTS
  ) {
    throw new UploadFailure(MULTIPART_LIMIT_ERROR, 413)
  }
  return Math.min(ceiling, Math.max(MIN_PART_BYTES, minForParts, target))
}

/**
 * Splits files by the server's maximum file size, which it checks again.
 * A null or non-finite limit means unlimited.
 */
export function partitionBySize<T extends { readonly size: number }>(
  files: readonly T[],
  maxSize: number | null
) {
  if (maxSize === null || !Number.isFinite(maxSize)) {
    return { fitting: [...files], tooLarge: [] as T[] }
  }
  const fitting: T[] = []
  const tooLarge: T[] = []
  for (const file of files)
    (file.size > maxSize ? tooLarge : fitting).push(file)
  return { fitting, tooLarge }
}

type Reply = {
  status: number
  statusText: string
  body: unknown
  retryAfterSeconds?: number
  etag?: string | null
}

function readJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined
}

function abortReason(signal?: AbortSignal): Error {
  return isUploadPaused(signal?.reason) ? uploadPaused() : uploadCancelled()
}

function parseRetryAfter(request: XMLHttpRequest): number | undefined {
  if (typeof request.getResponseHeader !== 'function') return undefined
  const raw = request.getResponseHeader('Retry-After')
  if (!raw) return undefined
  const seconds = Number(raw)
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined
}

/** XMLHttpRequest, because fetch can't report upload progress. */
function send(
  method: 'GET' | 'POST' | 'PUT',
  url: string,
  body: XMLHttpRequestBodyInit | null,
  headers: Record<string, string>,
  onProgress?: (loaded: number, total: number) => void,
  signal?: AbortSignal,
  { withCredentials }: { withCredentials?: boolean } = {}
) {
  return new Promise<Reply>((resolve, reject) => {
    if (signal?.aborted) return reject(abortReason(signal))
    const request = new XMLHttpRequest()
    const cancel = () => request.abort()
    signal?.addEventListener('abort', cancel, { once: true })
    const settle = () => signal?.removeEventListener('abort', cancel)
    if (onProgress)
      request.upload.addEventListener('progress', (event) => {
        if (event.lengthComputable) onProgress(event.loaded, event.total)
      })
    request.addEventListener('load', () => {
      settle()
      const etag =
        typeof request.getResponseHeader === 'function'
          ? request.getResponseHeader('ETag')
          : null
      resolve({
        status: request.status,
        statusText: request.statusText,
        body: readJson(request.responseText),
        retryAfterSeconds: parseRetryAfter(request),
        etag,
      })
    })
    request.addEventListener('error', () => {
      settle()
      reject(new Error(NETWORK_ERROR))
    })
    request.addEventListener('abort', () => {
      settle()
      reject(signal?.aborted ? abortReason(signal) : new Error(NETWORK_ERROR))
    })
    request.open(method, url)
    if (withCredentials !== undefined) request.withCredentials = withCredentials
    for (const [name, value] of Object.entries(headers))
      request.setRequestHeader(name, value)
    request.send(body)
  })
}

const succeeded = (reply: Reply) => reply.status >= 200 && reply.status < 300

function isProxyPayloadTooLarge(reply: Reply): boolean {
  return reply.status === 413 && typeof field(reply.body, 'error') !== 'string'
}

function failure(reply: Reply, fallback: string) {
  const message = field(reply.body, 'error')
  return new UploadFailure(
    typeof message === 'string' && message
      ? message
      : reply.status === 413
        ? REQUEST_TOO_LARGE
        : fallback,
    reply.status,
    reply.retryAfterSeconds
  )
}

function waitForBackoff(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortReason(signal))
    const onAbort = () => {
      clearTimeout(timer)
      reject(abortReason(signal))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

async function withRetry<T>(
  work: () => Promise<T>,
  {
    maxRetries = 0,
    retryBaseMs = 500,
    signal,
    onBackoff,
    shouldRetry = isTransientError,
  }: {
    maxRetries?: number
    retryBaseMs?: number
    signal?: AbortSignal
    onBackoff?: UploadTransferOptions['onBackoff']
    shouldRetry?: (error: unknown) => boolean
  }
): Promise<T> {
  let attempt = 0
  for (;;) {
    try {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- retries one operation with exponential backoff
      return await work()
    } catch (error) {
      if (attempt >= maxRetries || !shouldRetry(error)) throw error
      const retryAfterMs =
        error instanceof UploadFailure && error.retryAfterSeconds
          ? Math.min(60_000, error.retryAfterSeconds * 1000)
          : 0
      const jitter = Math.random() * retryBaseMs * 0.25
      const delayMs = Math.max(
        retryAfterMs,
        Math.min(15_000, retryBaseMs * 2 ** attempt + jitter)
      )
      attempt += 1
      onBackoff?.(true)
      try {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- waits out backoff before the next retry attempt
        await waitForBackoff(delayMs, signal)
      } finally {
        onBackoff?.(false)
      }
    }
  }
}

/** The profile and folder go in headers: the server fixes them before reading the file. */
function selectionHeaders(options: UploadOptions): Record<string, string> {
  return {
    ...(options.profileId !== undefined && {
      'X-Upload-Profile': options.profileId ?? 'none',
    }),
    // Null says "no folder", over one the saved settings name.
    ...(options.folderId !== undefined && {
      'X-Upload-Folder': options.folderId ?? 'none',
    }),
  }
}

function multipartBody(file: File, options: UploadOptions) {
  const body = new FormData()
  body.append('file', file)
  if (options.visibility) body.append('visibility', options.visibility)
  if (options.password) body.append('password', options.password)
  if (options.expiration) body.append('expiration', options.expiration)
  if (options.expiresAt !== undefined)
    body.append('expiresAt', options.expiresAt?.toISOString() ?? '')
  if (options.expiryAction) body.append('expiryAction', options.expiryAction)
  if (options.tagIds) body.append('tagIds', JSON.stringify(options.tagIds))
  return body
}

/**
 * Cancels an unfinished chunked upload session on the server so storage parts
 * are freed immediately. Safe to call best-effort on cancel.
 */
export function abandonUploadSession(
  uploadId: string,
  accountId?: string | null
) {
  forgetResumeSession(accountId, uploadId)
  void fetch(`/api/files/chunks/${encodeURIComponent(uploadId)}`, {
    method: 'DELETE',
    keepalive: true,
  }).catch(() => {})
}

async function uploadWhole(
  file: File,
  options: UploadOptions,
  onProgress?: Progress,
  signal?: AbortSignal,
  transfer: UploadTransferOptions = {}
) {
  const maxRetries = transfer.maxRetries ?? 0
  let sentAllBytes = false
  try {
    return await withRetry(
      async () => {
        sentAllBytes = false
        const reply = await send(
          'POST',
          '/api/files',
          multipartBody(file, options),
          selectionHeaders(options),
          (loaded, total) => {
            // XHR counts the multipart envelope. Scale its fraction to file bytes.
            if (loaded >= total) sentAllBytes = true
            if (total > 0)
              onProgress?.(
                Math.min(file.size, Math.floor((loaded / total) * file.size))
              )
          },
          signal
        )
        // If a reverse proxy rejects a 5–10 MiB whole-file POST with bare 413,
        // automatically fall back to 5 MiB chunked upload.
        if (isProxyPayloadTooLarge(reply) && file.size > MIN_PART_BYTES) {
          proxyPartCeiling = MIN_PART_BYTES
          return uploadInParts(file, options, onProgress, signal, {
            ...transfer,
            resume: null,
          })
        }
        if (!succeeded(reply))
          throw failure(reply, `Couldn’t upload the file. ${reply.statusText}`)
        const uploaded = parseUploadResponse(field(reply.body, 'data'))
        onProgress?.(file.size)
        return uploaded
      },
      {
        maxRetries,
        retryBaseMs: transfer.retryBaseMs ?? 500,
        onBackoff: (waiting) => {
          if (waiting) onProgress?.(0)
          transfer.onBackoff?.(waiting)
        },
        signal,
        // Never blindly retry a lost connection after 100% of bytes left on a
        // non-idempotent POST; explicit retryable HTTP statuses (429/502/503/504)
        // or pre-completion network drops are safe to retry.
        shouldRetry: (error) => {
          if (!isTransientError(error)) return false
          if (error instanceof UploadFailure) return error.status !== 500
          return !sentAllBytes
        },
      }
    )
  } catch (error) {
    throw error
  }
}

async function startChunkedUpload(
  file: File,
  options: UploadOptions,
  partSize: number | undefined,
  signal?: AbortSignal
): Promise<ChunkResumeState> {
  const reply = await send(
    'POST',
    '/api/files/chunks',
    JSON.stringify({
      filename: file.name,
      mimeType: file.type || 'application/octet-stream',
      size: file.size,
      ...(partSize !== undefined && { partSize }),
      profileId: options.profileId,
      folderId: options.folderId,
      visibility: options.visibility,
      password: options.password || undefined,
      expiration: options.expiration,
      expiresAt:
        options.expiresAt === undefined
          ? undefined
          : (options.expiresAt?.toISOString() ?? null),
      expiryAction: options.expiryAction,
      tagIds: options.tagIds,
    }),
    JSON_HEADERS,
    undefined,
    signal
  )
  if (!succeeded(reply)) throw failure(reply, 'Couldn’t start the upload.')
  const session = field(reply.body, 'data')
  const uploadId = field(session, 'uploadId')
  if (typeof uploadId !== 'string' || !uploadId || !field(session, 'fileKey'))
    throw new Error('Couldn’t start the upload.')

  const rawProvider = field(session, 'storageProvider')
  const storageProvider =
    rawProvider === 's3' || rawProvider === 'local' ? rawProvider : undefined
  const maxPartSize =
    typeof field(session, 'maxPartSize') === 'number'
      ? (field(session, 'maxPartSize') as number)
      : undefined
  const directMaxPartSize =
    typeof field(session, 'directMaxPartSize') === 'number'
      ? (field(session, 'directMaxPartSize') as number)
      : undefined
  const rawExpires = field(session, 'expiresAt')
  const expiresAt =
    typeof rawExpires === 'string' ? Date.parse(rawExpires) : undefined

  const effectiveCeiling =
    storageProvider === 's3' && !directS3Blocked && directMaxPartSize
      ? directMaxPartSize
      : Math.min(
          maxPartSize ?? DEFAULT_PROXY_MAX_PART_BYTES,
          proxyPartCeiling ?? Infinity
        )

  const chosenPartSize = partSize ?? choosePartSize(file.size, effectiveCeiling)

  return {
    uploadId,
    partSize: chosenPartSize,
    storageProvider,
    maxPartSize,
    directMaxPartSize,
    expiresAt:
      expiresAt && Number.isFinite(expiresAt)
        ? expiresAt
        : Date.now() + 24 * 60 * 60 * 1000,
    parts: new Map(),
  }
}

type InspectedSession =
  | { kind: 'completed'; file: UploadResponse }
  | { kind: 'resumable'; session: ChunkResumeState }

async function inspectChunkSession(
  file: File,
  uploadId: string,
  expectedPartSize: number,
  options: UploadOptions,
  signal?: AbortSignal
): Promise<InspectedSession | null> {
  try {
    const reply = await send(
      'GET',
      `/api/files/chunks/${encodeURIComponent(uploadId)}`,
      null,
      {},
      undefined,
      signal
    )
    if (!succeeded(reply)) return null
    const data = field(reply.body, 'data')
    const serverSize = field(data, 'size') ?? field(data, 'totalSize')
    if (serverSize !== file.size) return null

    const serverEffective = field(data, 'effectiveOptions') as
      ServerEffectiveOptions | undefined
    if (!effectiveOptionsMatch(options, serverEffective)) return null

    const serverPartSize = field(data, 'partSize')
    const partSize =
      typeof serverPartSize === 'number' && serverPartSize > 0
        ? serverPartSize
        : expectedPartSize
    if (partSize !== expectedPartSize) return null
    const totalParts = Math.ceil(file.size / partSize)
    if (totalParts > MAX_UPLOAD_PARTS) return null

    const rawParts = field(data, 'parts')
    const parts = new Map<number, UploadedPartRecord>()
    if (Array.isArray(rawParts)) {
      for (const entry of rawParts) {
        if (signal?.aborted) throw abortReason(signal)
        const partNumber = field(entry, 'PartNumber')
        const etag = field(entry, 'ETag')
        const size = field(entry, 'size')
        const sha256 = field(entry, 'sha256')
        if (
          typeof partNumber !== 'number' ||
          !Number.isInteger(partNumber) ||
          partNumber < 1 ||
          partNumber > totalParts ||
          typeof etag !== 'string' ||
          etag.length === 0 ||
          typeof size !== 'number' ||
          size <= 0
        ) {
          return null
        }
        const start = (partNumber - 1) * partSize
        const end = Math.min(start + partSize, file.size)
        if (start >= file.size || end - start !== size) return null
        const matches = await verifyResumedPart(file.slice(start, end), {
          ETag: etag,
          size,
          sha256: typeof sha256 === 'string' ? sha256 : undefined,
        })
        // Any mismatched or unverifiable part aborts reuse so two different
        // files can never be spliced together or confused across a reload.
        if (!matches) return null
        parts.set(partNumber, { ETag: etag, size })
      }
    }

    if (field(data, 'completed') === true) {
      const completedFile = field(data, 'file')
      if (!completedFile || parts.size !== totalParts) return null
      let verifiedBytes = 0
      for (let partNumber = 1; partNumber <= totalParts; partNumber++) {
        const rec = parts.get(partNumber)
        if (!rec) return null
        verifiedBytes += rec.size
      }
      if (verifiedBytes !== file.size) return null
      return { kind: 'completed', file: parseUploadResponse(completedFile) }
    }
    const rawProvider = field(data, 'storageProvider')
    const storageProvider =
      rawProvider === 's3' || rawProvider === 'local' ? rawProvider : undefined
    const rawExpires = field(data, 'expiresAt')
    const expiresAt =
      typeof rawExpires === 'string' ? Date.parse(rawExpires) : undefined
    return {
      kind: 'resumable',
      session: {
        uploadId,
        partSize,
        storageProvider,
        maxPartSize:
          typeof field(data, 'maxPartSize') === 'number'
            ? (field(data, 'maxPartSize') as number)
            : undefined,
        directMaxPartSize:
          typeof field(data, 'directMaxPartSize') === 'number'
            ? (field(data, 'directMaxPartSize') as number)
            : undefined,
        expiresAt:
          expiresAt && Number.isFinite(expiresAt)
            ? expiresAt
            : Date.now() + 24 * 60 * 60 * 1000,
        parts,
      },
    }
  } catch (error) {
    if (isUploadCancelled(error) || isUploadPaused(error)) throw error
    return null
  }
}

async function tryDirectS3Part(
  encodedUploadId: string,
  partNumber: number,
  chunk: Blob,
  onProgress: Progress,
  signal?: AbortSignal
): Promise<string | null> {
  const presign = await send(
    'GET',
    `/api/files/chunks/${encodedUploadId}/part/${partNumber}`,
    null,
    {},
    undefined,
    signal
  )
  if (!succeeded(presign)) {
    // 404/409/401/403 should propagate rather than silently trigger fallback.
    if (
      presign.status === 401 ||
      presign.status === 403 ||
      presign.status === 404 ||
      presign.status === 409
    ) {
      throw failure(presign, `Couldn’t upload the file. ${presign.statusText}`)
    }
    return null
  }
  const url = field(field(presign.body, 'data'), 'url')
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return null

  try {
    const put = await send('PUT', url, chunk, {}, onProgress, signal, {
      withCredentials: false,
    })
    if (succeeded(put) && put.etag) {
      return put.etag
    }
    // Missing exposed ETag header (CORS ExposeHeaders missing) or non-2xx from S3:
    // disable direct S3 for this tab and fall back to Flare's proxy route.
    directS3Blocked = true
    return null
  } catch (error) {
    if (isUploadCancelled(error) || isUploadPaused(error)) throw error
    // Network/CORS rejection on cross-origin S3 PUT: remember and fall back.
    directS3Blocked = true
    return null
  }
}

async function uploadSinglePart(
  session: ChunkResumeState,
  encodedUploadId: string,
  partNumber: number,
  chunk: Blob,
  onProgress: Progress,
  signal: AbortSignal | undefined,
  allowDirectS3: boolean
): Promise<string> {
  if (allowDirectS3 && session.storageProvider === 's3' && !directS3Blocked) {
    const directEtag = await tryDirectS3Part(
      encodedUploadId,
      partNumber,
      chunk,
      onProgress,
      signal
    )
    if (directEtag) return directEtag
    // Reset progress for this part before proxied fallback upload starts.
    onProgress(0)
  }

  // If falling back from direct S3 to Flare's proxy route, verify this session's
  // part size fits within the proxy route cap before sending doomed >64 MiB parts.
  const proxyCap = session.maxPartSize ?? DEFAULT_PROXY_MAX_PART_BYTES
  if (session.storageProvider === 's3' && session.partSize > proxyCap) {
    throw new S3FallbackNeedsSmallerPartsError()
  }

  const reply = await send(
    'PUT',
    `/api/files/chunks/${encodedUploadId}/part/${partNumber}`,
    chunk,
    {},
    onProgress,
    signal
  )
  if (!succeeded(reply))
    throw failure(reply, `Couldn’t upload the file. ${reply.statusText}`)
  const etag = field(field(reply.body, 'data'), 'etag')
  if (typeof etag !== 'string' || !etag)
    throw new Error('Couldn’t read the upload response.')
  return etag
}

/**
 * Resumable, sliding-window parallel chunked upload.
 * - Cancelling aborts requests and calls DELETE to free storage parts.
 * - Pausing aborts requests while preserving the server session & completed parts.
 * - Transient part failures retry automatically with exponential backoff.
 */
async function uploadInParts(
  file: File,
  options: UploadOptions,
  onProgress?: Progress,
  signal?: AbortSignal,
  transfer: UploadTransferOptions = {}
): Promise<UploadResponse> {
  const maxRetries = transfer.maxRetries ?? 0
  const retryBaseMs = transfer.retryBaseMs ?? 500
  const allowDirectS3 = transfer.allowDirectS3 !== false
  const accountId = transfer.accountId ?? null

  const optDigest = accountId ? resumeOptionsDigest(options) : null
  let fingerprint: string | null = null
  let session: ChunkResumeState | null = transfer.resume ?? null
  let resumed = Boolean(session && session.parts.size > 0)

  // Try cross-reload resume when no in-memory session was handed in.
  if (!session && accountId && optDigest) {
    fingerprint = await fingerprintFile(file)
    const saved = lookupResumeSession(accountId, fingerprint, optDigest)
    if (saved) {
      const inspected = await inspectChunkSession(
        file,
        saved.uploadId,
        saved.partSize,
        options,
        signal
      )
      if (inspected?.kind === 'completed') {
        forgetResumeSession(accountId, saved.uploadId)
        onProgress?.(file.size)
        return inspected.file
      }
      if (inspected?.kind === 'resumable') {
        session = inspected.session
        resumed = inspected.session.parts.size > 0
      } else {
        forgetResumeSession(accountId, saved.uploadId)
      }
    }
  }

  const startFreshSession = async (forcedPartSize?: number) => {
    const desiredPartSize =
      forcedPartSize ??
      (proxyPartCeiling
        ? choosePartSize(file.size, proxyPartCeiling)
        : undefined)
    const created = await withRetry(
      () => startChunkedUpload(file, options, desiredPartSize, signal),
      { maxRetries, retryBaseMs, signal, onBackoff: transfer.onBackoff }
    )
    if (accountId && optDigest) {
      fingerprint ??= await fingerprintFile(file)
      rememberResumeSession(accountId, {
        fingerprint,
        optionsDigest: optDigest,
        uploadId: created.uploadId,
        partSize: created.partSize,
        expiresAt: created.expiresAt ?? Date.now() + 24 * 60 * 60 * 1000,
      })
    }
    return created
  }

  if (!session) {
    session = await startFreshSession()
  }
  transfer.onSession?.(session, resumed)

  for (let restart = 0; restart < 2; restart++) {
    try {
      const result = await sendParts(file, session, onProgress, signal, {
        partConcurrency: transfer.partConcurrency ?? DEFAULT_PART_CONCURRENCY,
        maxRetries,
        retryBaseMs,
        onBackoff: transfer.onBackoff,
        allowDirectS3,
      })
      forgetResumeSession(accountId, session.uploadId)
      return result
    } catch (error) {
      if (isUploadCancelled(error)) {
        abandonUploadSession(session.uploadId, accountId)
        throw error
      }
      if (isUploadPaused(error)) {
        // Keep session & completed parts intact for instant resume.
        throw error
      }
      // If direct-to-S3 fallback switched transports and the session's part size
      // exceeds the Flare S3 proxy cap (64 MiB), restart with proxy-sized parts.
      if (restart === 0 && error instanceof S3FallbackNeedsSmallerPartsError) {
        abandonUploadSession(session.uploadId, accountId)
        const proxyCap = session.maxPartSize ?? DEFAULT_PROXY_MAX_PART_BYTES
        const nextPartSize = choosePartSize(file.size, proxyCap)
        onProgress?.(0)
        session = await startFreshSession(nextPartSize)
        resumed = false
        transfer.onSession?.(session, false)
        continue
      }
      // If a reverse proxy rejected a >5 MiB part with bare 413, abandon the
      // session (even if a smaller tail part succeeded concurrently) and step
      // down to 5 MiB parts once when the file fits within 10,000 parts.
      if (
        restart === 0 &&
        error instanceof UploadFailure &&
        error.status === 413 &&
        error.message === REQUEST_TOO_LARGE &&
        session.partSize > MIN_PART_BYTES
      ) {
        abandonUploadSession(session.uploadId, accountId)
        proxyPartCeiling = MIN_PART_BYTES
        const nextPartSize = choosePartSize(file.size, MIN_PART_BYTES)
        onProgress?.(0)
        session = await startFreshSession(nextPartSize)
        resumed = false
        transfer.onSession?.(session, false)
        continue
      }
      // If a resumed session expired or storage changed (404/409), clear the
      // stale resume pointer and restart cleanly once when resuming.
      if (
        restart === 0 &&
        resumed &&
        error instanceof UploadFailure &&
        (error.status === 404 || error.status === 409)
      ) {
        forgetResumeSession(accountId, session.uploadId)
        onProgress?.(0)
        session = await startFreshSession()
        resumed = false
        transfer.onSession?.(session, false)
        continue
      }
      throw error
    }
  }

  throw new Error('Couldn’t finish the upload.')
}

async function sendParts(
  file: File,
  session: ChunkResumeState,
  onProgress: Progress | undefined,
  signal: AbortSignal | undefined,
  {
    partConcurrency,
    maxRetries,
    retryBaseMs,
    onBackoff,
    allowDirectS3,
  }: {
    partConcurrency: number
    maxRetries: number
    retryBaseMs: number
    onBackoff?: UploadTransferOptions['onBackoff']
    allowDirectS3: boolean
  }
) {
  const encodedUploadId = encodeURIComponent(session.uploadId)
  const { partSize } = session
  const count = Math.ceil(file.size / partSize)
  const sent = new Map<number, number>()

  // Seed completed bytes from resumed parts so progress stays accurate.
  for (const [partNumber, record] of session.parts.entries()) {
    sent.set(partNumber, record.size)
  }

  const reportTotal = () => {
    let total = 0
    for (const value of sent.values()) total += value
    onProgress?.(Math.min(file.size, total))
  }
  const reportPart = (part: number, bytes: number) => {
    sent.set(part, bytes)
    reportTotal()
  }

  if (sent.size > 0) reportTotal()

  // Queue only parts not yet uploaded.
  const queue: number[] = []
  for (let part = 1; part <= count; part++) {
    if (!session.parts.has(part)) queue.push(part)
  }

  if (queue.length > 0) {
    const groupController = new AbortController()
    const forwardAbort = () =>
      groupController.abort(signal?.reason ?? uploadCancelled())
    if (signal?.aborted) forwardAbort()
    signal?.addEventListener('abort', forwardAbort, { once: true })

    let cursor = 0
    let firstError: unknown = null

    const worker = async () => {
      while (cursor < queue.length && !groupController.signal.aborted) {
        const part = queue[cursor++]!
        const start = (part - 1) * partSize
        const end = Math.min(part * partSize, file.size)
        const chunk = file.slice(start, end)
        try {
          // react-doctor-disable-next-line react-doctor/async-await-in-loop -- sliding-window worker pulls the next un-uploaded part as soon as this one finishes
          const etag = await withRetry(
            () =>
              uploadSinglePart(
                session,
                encodedUploadId,
                part,
                chunk,
                (bytes) => reportPart(part, bytes),
                groupController.signal,
                allowDirectS3
              ),
            {
              maxRetries,
              retryBaseMs,
              onBackoff,
              signal: groupController.signal,
            }
          )
          session.parts.set(part, { ETag: etag, size: chunk.size })
          reportPart(part, chunk.size)
        } catch (error) {
          // If this part failed (or paused/cancelled), stop sibling workers
          // immediately and keep only already-completed parts in `sent`.
          sent.delete(part)
          if (firstError === null) {
            firstError = error
            groupController.abort(
              isUploadPaused(error) ? uploadPaused() : uploadCancelled()
            )
          }
          return
        }
      }
    }

    const workers = Math.max(1, Math.min(partConcurrency, queue.length))
    try {
      await Promise.all(Array.from({ length: workers }, () => worker()))
    } finally {
      signal?.removeEventListener('abort', forwardAbort)
    }

    if (firstError !== null) {
      if (signal?.aborted) throw abortReason(signal)
      throw firstError
    }
  }

  if (signal?.aborted) throw abortReason(signal)

  const orderedParts = [...session.parts.entries()]
    .map(([PartNumber, { ETag }]) => ({ ETag, PartNumber }))
    .sort((a, b) => a.PartNumber - b.PartNumber)

  // Server completion is idempotent: retrying on transient network/5xx errors
  // returns the committed file without creating duplicates.
  return withRetry(
    async () => {
      const reply = await send(
        'POST',
        `/api/files/chunks/${encodedUploadId}/complete`,
        JSON.stringify({ parts: orderedParts }),
        JSON_HEADERS,
        undefined,
        signal
      )
      if (!succeeded(reply)) throw failure(reply, 'Couldn’t finish the upload.')
      // Completion answers without the `data` envelope.
      return parseUploadResponse(reply.body)
    },
    // A lost completion reply can mean the file is already saved. Stay in
    // Finishing while we retrieve its link, without reopening Cancel.
    { maxRetries, retryBaseMs, signal }
  )
}

export function uploadFile(
  file: File,
  options: UploadOptions,
  onProgress?: Progress,
  signal?: AbortSignal,
  transfer?: UploadTransferOptions
): Promise<UploadResponse> {
  return file.size > WHOLE_FILE_MAX_BYTES || Boolean(transfer?.resume)
    ? uploadInParts(file, options, onProgress, signal, transfer)
    : uploadWhole(file, options, onProgress, signal, transfer)
}

/** Always one request, which the server checks for `pastes.create`. */
export async function uploadPaste(
  file: File,
  options: UploadOptions
): Promise<UploadResponse> {
  const reply = await send('POST', '/api/files', multipartBody(file, options), {
    'X-Flare-Paste': 'true',
    ...selectionHeaders(options),
  })
  if (!succeeded(reply))
    throw failure(reply, 'Couldn’t create the paste. Try again.')
  return parseUploadResponse(field(reply.body, 'data'))
}
