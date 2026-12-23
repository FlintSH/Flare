import type { File, Prisma } from '@prisma/client'
import { createHash, randomUUID } from 'node:crypto'
import {
  mkdir,
  readFile,
  readdir,
  rename,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

import type { AuthenticatedUser } from '@/lib/auth/api-auth'
import { getConfig, readConfig } from '@/lib/config'
import { lockUploadSession } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { hashFilePassword } from '@/lib/files/password-hash'
import { HttpError } from '@/lib/http/errors'
import { parseInput, readJson } from '@/lib/http/request'
import { loggers } from '@/lib/logger'
import { safeJoin, validatePathSegment } from '@/lib/security/paths'
import { getStorageProvider } from '@/lib/storage'
import {
  captureStorageTarget,
  parseStorageTarget,
  sameStorageTarget,
} from '@/lib/storage/targets'
import type { StorageTarget } from '@/lib/storage/targets'

import { assertFits, uploadCapacity } from './capacity'
import { uploadDisplayName } from './display-name'
import {
  cleanupUncommittedUpload,
  enqueueUploadProcessing,
  finalizeUpload,
  prepareUploadDestination,
} from './finalize'
import { uploadLinks } from './links'
import {
  UploadError,
  applyUploadOverrides,
  requestUploadOptions,
  resolveUploadOptions,
  tokenFixesUploads,
  tokenUploadOptions,
} from './options'
import {
  type ResolvedUploadOptions,
  UPLOAD_SETTING_KEYS,
  requestFields,
  uploadRequestOptionFields,
} from './schema'

const TEMP_DIR = join(process.cwd(), 'tmp', 'uploads')
/** Keep paused or interrupted chunk sessions resumable for 24 hours of inactivity. */
export const CHUNK_SESSION_TTL_MS = 24 * 60 * 60 * 1000
/** Maximum number of parts supported by multipart upload and completion routes. */
export const MAX_MULTIPART_PARTS = 10_000
/** Local part uploads stream directly to disk, so parts up to 1 GiB use negligible RAM. */
export const LOCAL_MAX_PART_BYTES = 1024 * 1024 * 1024
/** Proxied S3 part uploads buffer one part before calling S3. */
export const S3_PROXY_MAX_PART_BYTES = 64 * 1024 * 1024
/** Browser direct-to-S3 presigned PUT part ceiling (10,000 parts easily covers 5 TiB). */
export const S3_DIRECT_MAX_PART_BYTES = 1024 * 1024 * 1024

const cleanupTimer = setInterval(async () => {
  try {
    for (const name of await readdir(TEMP_DIR)) {
      if (!/^meta-[a-z0-9]+$/.test(name)) continue
      try {
        const path = safeJoin(TEMP_DIR, name)
        const metadata = await readUploadMetadataFile(path)
        if (
          metadata &&
          Date.now() - metadata.lastActivity > CHUNK_SESSION_TTL_MS
        )
          await forgetExpiredSession(name.slice('meta-'.length))
      } catch {
        /* Another process may have removed the expired session. */
      }
    }
  } catch {
    /* The directory is created on the first chunk upload. */
  }
}, 3_600_000)
cleanupTimer.unref()

function metadataPath(id: string): string {
  if (!/^[a-z0-9]{1,100}$/.test(id)) throw new UploadError('Invalid upload ID.')
  return safeJoin(TEMP_DIR, `meta-${validatePathSegment(id)}`)
}

async function readUploadMetadataFile(
  path: string
): Promise<UploadMetadata | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as UploadMetadata
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/** Frees what storage holds of an upload that ended without a file. */
async function abortUploadSessionStorage(metadata: UploadMetadata) {
  try {
    const storage = await getUploadStorage(metadata)
    // Its parts may have been joined by a request that then lost the database,
    // and could neither publish the file nor take it away again.
    await cleanupUncommittedUpload(storage, metadata.fileKey)
    await storage.abortMultipartUpload(metadata.fileKey, metadata.s3UploadId)
  } catch (error) {
    // Storage that changed or already forgot the upload has nothing to free.
    loggers.files.warn('Could not abort an abandoned chunked upload', {
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

const lockPostAborts = new WeakMap<Prisma.TransactionClient, UploadMetadata[]>()

/**
 * Re-reads and removes an expired session under `withUploadLock(id)` so an
 * expiry sweep can never race an in-flight completion or destroy a freshly
 * touched session. Storage parts are aborted only after the lock releases.
 */
async function forgetExpiredSession(
  id: string
): Promise<UploadMetadata | null> {
  const path = metadataPath(id)
  return withUploadLock(id, async (tx) => {
    const fresh = await readUploadMetadataFile(path)
    if (!fresh) return null
    if (Date.now() - fresh.lastActivity <= CHUNK_SESSION_TTL_MS) return fresh
    const finished = await tx.file.findFirst({
      where: { userId: fresh.userId, path: fresh.fileKey },
      select: { id: true },
    })
    await unlink(path).catch(() => {})
    if (!finished) lockPostAborts.get(tx)?.push(fresh)
    return null
  })
}
export interface RecordedPart {
  etag: string
  size: number
  sha256?: string
}

export interface UploadMetadata {
  fileKey: string
  filename: string
  mimeType: string
  totalSize: number
  partSize?: number
  parts?: Record<string, RecordedPart>
  userId: string
  visibility: 'PUBLIC' | 'PRIVATE'
  password: string | null
  passwordHash?: string | null
  lastActivity: number
  urlPath: string
  s3UploadId: string
  options?: ResolvedUploadOptions
  storageFingerprint?: string
  storageTarget?: StorageTarget
  /** The MCP upload URL that opened it, which alone may continue it. */
  transfer?: string
}

/** A multipart ID belongs to the backend that started it, so a storage change ends the upload. */
export async function getUploadStorage(metadata: UploadMetadata) {
  const target = parseStorageTarget(metadata.storageTarget)
  const storage = await getStorageProvider()
  if (!target || !sameStorageTarget(target, captureStorageTarget(storage)))
    throw new UploadError(
      'Storage changed during this upload. Please start a new upload.',
      409
    )
  return storage
}

async function fingerprint(tx?: Prisma.TransactionClient) {
  const config = tx ? await readConfig(tx) : await getConfig()
  const { provider, s3 } = config.settings.general.storage
  return createHash('sha256')
    .update(JSON.stringify({ provider, s3 }))
    .digest('hex')
}

export async function getUploadMetadata(
  id: string,
  transaction?: Prisma.TransactionClient
): Promise<UploadMetadata | null> {
  const path = metadataPath(id)
  const value = await readUploadMetadataFile(path)
  if (!value) return null
  if (Date.now() - value.lastActivity > CHUNK_SESSION_TTL_MS) {
    if (!transaction) return forgetExpiredSession(id)
    const finished = await transaction.file.findFirst({
      where: { userId: value.userId, path: value.fileKey },
      select: { id: true },
    })
    await unlink(path).catch(() => {})
    if (!finished) {
      const deferred = lockPostAborts.get(transaction)
      if (deferred) deferred.push(value)
      else await abortUploadSessionStorage(value)
    }
    return null
  }
  return value
}

/** Whether no upload is open under this ID any more, or none ever was. */
export async function chunkUploadEnded(id: string): Promise<boolean> {
  const session = await readUploadMetadataFile(metadataPath(id))
  return !session || Date.now() - session.lastActivity > CHUNK_SESSION_TTL_MS
}

export async function saveUploadMetadata(id: string, metadata: UploadMetadata) {
  if (!/^[a-z0-9]{1,100}$/.test(id)) throw new UploadError('Invalid upload ID.')
  const filename = `meta-${validatePathSegment(id)}`
  const path = safeJoin(TEMP_DIR, filename)
  const temporary = safeJoin(TEMP_DIR, `${filename}.${randomUUID()}.tmp`)
  await mkdir(TEMP_DIR, { recursive: true, mode: 0o700 })
  await writeFile(temporary, JSON.stringify(metadata), { mode: 0o600 })
  await rename(temporary, path)
}

function matchesSettingValue(left: unknown, right: unknown) {
  if (Array.isArray(left) && Array.isArray(right)) {
    const selected = new Set(left)
    return (
      selected.size === new Set(right).size &&
      right.every((entry) => selected.has(entry))
    )
  }
  return left === right
}

/** Refuses a token a session that other upload settings than its own opened. */
function assertTokenOwnsOptions(
  user: AuthenticatedUser,
  { options }: UploadMetadata
) {
  if (
    user.apiToken?.profileId &&
    options?.profileId !== user.apiToken.profileId
  )
    throw new UploadError('This token cannot access this upload profile.', 403)
  if (
    user.apiToken &&
    !user.apiToken.profileId &&
    tokenFixesUploads(user.apiToken)
  ) {
    const tokenOptions = tokenUploadOptions(user.apiToken)
    if (tokenOptions) {
      for (const key of UPLOAD_SETTING_KEYS) {
        if (
          tokenOptions[key] !== undefined &&
          !matchesSettingValue(tokenOptions[key], options?.[key])
        )
          throw new UploadError(
            'This token cannot access this upload session.',
            403
          )
      }
    }
  }
}

/**
 * The account's session under this ID. One an MCP upload URL opened is found
 * only through that URL, named as `transfer`: publishing it checks the agent
 * and the URL as well, which the account's other clients would skip.
 */
export async function requireUploadMetadata(
  user: AuthenticatedUser,
  id: string,
  transaction?: Prisma.TransactionClient,
  transfer?: string
) {
  const metadata = await getUploadMetadata(id, transaction)
  if (
    !metadata ||
    metadata.userId !== user.id ||
    metadata.transfer !== transfer
  )
    throw new UploadError('Upload not found.', 404)
  // An upload URL reads its options again when it publishes the file, so a
  // token's settings hold then whatever its session was opened with.
  if (transfer === undefined) assertTokenOwnsOptions(user, metadata)
  if (
    metadata.storageFingerprint &&
    metadata.storageFingerprint !== (await fingerprint(transaction))
  )
    throw new UploadError(
      'Storage changed during this upload. Please start a new upload.',
      409
    )
  return metadata
}

const initSchema = requestFields({
  ...uploadRequestOptionFields,
  filename: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(255),
  size: z.number().int().positive(),
  partSize: z.number().int().min(1).max(S3_DIRECT_MAX_PART_BYTES).optional(),
})

export async function initializeChunkUpload(
  req: Request,
  user: AuthenticatedUser
) {
  const {
    filename: requestedName,
    mimeType,
    size,
    partSize,
    ...bodyOptions
  } = await readJson(req, initSchema)
  // A path in `filename` names the file, never a storage location.
  const filename = uploadDisplayName(requestedName)
  if (!filename) throw new UploadError('Invalid filename.')
  const selection = requestUploadOptions(req)
  if (
    selection.profileId !== undefined &&
    bodyOptions.profileId !== undefined &&
    selection.profileId !== bodyOptions.profileId
  )
    throw new UploadError('Conflicting profile selections.')
  if (
    selection.folderId !== undefined &&
    bodyOptions.folderId !== undefined &&
    selection.folderId !== bodyOptions.folderId
  )
    throw new UploadError('Conflicting upload folder selections.')
  const options = await resolveUploadOptions(user, {
    ...bodyOptions,
    ...selection,
  })
  const uploadId = randomUUID().replace(/-/g, '')
  const { fileKey, storageProvider, lastActivity } = await (
    await prepareChunkUpload(user, {
      filename,
      mimeType,
      size,
      partSize,
      options,
    })
  )(uploadId)
  return {
    uploadId,
    fileKey,
    storageProvider,
    maxPartSize:
      storageProvider === 'local'
        ? LOCAL_MAX_PART_BYTES
        : S3_PROXY_MAX_PART_BYTES,
    ...(storageProvider === 's3' && {
      directMaxPartSize: S3_DIRECT_MAX_PART_BYTES,
    }),
    expiresAt: new Date(lastActivity + CHUNK_SESSION_TTL_MS).toISOString(),
  }
}

/** What a chunked upload is opened with, however it was asked for. */
type NewChunkUpload = {
  /** A name `uploadDisplayName` gave. */
  filename: string
  mimeType: string
  size: number
  partSize?: number
  options: ResolvedUploadOptions
  /** A password hash prepared earlier, in place of `options.password`. */
  passwordHash?: string | null
  transfer?: string
}

/**
 * Checks everything a new session needs, and answers what opens it under an
 * ID. That last step reads nothing from the database, so a caller may take it
 * while it holds the ID's lock.
 */
export async function prepareChunkUpload(
  user: AuthenticatedUser,
  {
    filename,
    mimeType,
    size,
    partSize,
    options,
    passwordHash: preparedHash,
    transfer,
  }: NewChunkUpload
) {
  assertFits(uploadCapacity(await getConfig(), user, user.storageUsed), size)
  const [destination, storage] = await Promise.all([
    prepareUploadDestination(user, filename, options),
    getStorageProvider(),
  ])
  const largestPartCap =
    storage.kind === 'local' ? LOCAL_MAX_PART_BYTES : S3_DIRECT_MAX_PART_BYTES
  if (size > largestPartCap * MAX_MULTIPART_PARTS) {
    throw new UploadError(
      'This file exceeds the maximum supported multipart upload size.',
      413
    )
  }
  if (
    partSize !== undefined &&
    Math.ceil(size / partSize) > MAX_MULTIPART_PARTS
  ) {
    throw new UploadError(
      'Part size is too small for this file size (maximum 10,000 parts).'
    )
  }
  const [passwordHash, storageFingerprint] = await Promise.all([
    preparedHash !== undefined
      ? preparedHash
      : hashFilePassword(options.password),
    fingerprint(),
  ])
  return async (uploadId: string) => {
    const s3UploadId = await storage.initializeMultipartUpload(
      destination.filePath,
      mimeType
    )
    const metadata: UploadMetadata = {
      fileKey: destination.filePath,
      filename: destination.displayName,
      mimeType,
      totalSize: size,
      ...(partSize !== undefined && { partSize }),
      parts: {},
      userId: user.id,
      visibility: options.visibility,
      password: null,
      passwordHash,
      lastActivity: Date.now(),
      urlPath: destination.urlPath,
      s3UploadId,
      options: { ...options, password: null },
      storageFingerprint,
      storageTarget: captureStorageTarget(storage),
      ...(transfer !== undefined && { transfer }),
    }
    try {
      await saveUploadMetadata(uploadId, metadata)
    } catch (error) {
      await storage
        .abortMultipartUpload(destination.filePath, s3UploadId)
        .catch(() => {})
      throw error
    }
    return { ...metadata, storageProvider: storage.kind }
  }
}

/**
 * Drops the session an upload URL opened for a file that is published, or
 * whose parts are gone. The URL opens a file under the same ID every time, so
 * a session opened since then is left alone. A web client's always is: it
 * answers a client that lost the answer to its completion.
 */
export async function forgetChunkUpload(
  id: string,
  { fileKey, transfer }: UploadMetadata
): Promise<void> {
  if (transfer === undefined) return
  const path = metadataPath(id)
  const current = await readUploadMetadataFile(path).catch(() => null)
  if (current?.fileKey === fileKey) await unlink(path).catch(() => {})
}

/** Whether storage failed because it does not have the parts a session lists. */
function partsAreGone(error: unknown): boolean {
  const { name, code } = (error ?? {}) as { name?: string; code?: string }
  return name === 'NoSuchUpload' || name === 'InvalidPart' || code === 'ENOENT'
}

/** Bumps session activity under the session lock without clobbering concurrent part updates. */
export async function touchUploadSession(
  user: AuthenticatedUser,
  id: string
): Promise<UploadMetadata> {
  return withUploadLock(id, async (transaction) => {
    const metadata = await requireUploadMetadata(user, id, transaction)
    metadata.lastActivity = Date.now()
    await saveUploadMetadata(id, metadata)
    return metadata
  })
}

/**
 * Records a part that finished uploading outside the session lock. If the
 * session was abandoned or completed while the part was in flight, this
 * refuses the late part and removes any stray local part directory.
 */
export async function recordUploadedPart(
  user: AuthenticatedUser,
  id: string,
  partNumber: number,
  etag: string,
  size: number,
  initialMetadata: UploadMetadata,
  sha256?: string
): Promise<void> {
  let alreadyComplete = false
  try {
    await withUploadLock(id, async (transaction) => {
      const fresh = await requireUploadMetadata(
        user,
        id,
        transaction,
        initialMetadata.transfer
      )
      // An upload URL opens a file's session under the same ID each time. This
      // part went to the storage of one that has ended, not of this one.
      if (fresh.fileKey !== initialMetadata.fileKey)
        throw new UploadError('Upload not found.', 404)
      if (
        await transaction.file.findFirst({
          where: { userId: user.id, path: fresh.fileKey },
          select: { id: true },
        })
      ) {
        alreadyComplete = true
        throw new UploadError('This upload is already complete.', 409)
      }
      fresh.parts = {
        ...fresh.parts,
        [String(partNumber)]: { etag, size, ...(sha256 && { sha256 }) },
      }
      fresh.lastActivity = Date.now()
      await saveUploadMetadata(id, fresh)
    })
  } catch (error) {
    // If the upload was cancelled or completed while this part was streaming to
    // local disk, clean up the recreated part directory rather than leaving an orphan.
    if (
      alreadyComplete ||
      (error instanceof UploadError && error.status === 404)
    ) {
      const storage = await getUploadStorage(initialMetadata).catch(() => null)
      if (storage?.kind === 'local')
        await storage
          .abortMultipartUpload(
            initialMetadata.fileKey,
            initialMetadata.s3UploadId
          )
          .catch(() => {})
    }
    throw error
  }
}

function effectiveOptionsSummary(metadata: UploadMetadata) {
  const opts = metadata.options
  const rawExpires: unknown = opts?.expiresAt
  const expiresAt =
    rawExpires instanceof Date
      ? rawExpires.toISOString()
      : typeof rawExpires === 'string'
        ? rawExpires
        : null
  return {
    visibility: opts?.visibility ?? metadata.visibility,
    expiration: opts?.expiration ?? 'DISABLED',
    expiresAt,
    expiryAction: opts?.expiryAction ?? 'DELETE',
    profileId: opts?.profileId ?? null,
    folderId: opts?.folderId ?? null,
    tagIds: opts?.tagIds ? [...opts.tagIds].sort() : [],
    hasPassword: Boolean(metadata.passwordHash || metadata.password),
  }
}

/**
 * Returns session metadata and already-uploaded parts so a paused or reloaded
 * client can resume without re-uploading completed parts. If the upload has
 * already finished while the session metadata still exists, returns
 * `completed: true` with the published `file` links.
 */
export async function getChunkUploadStatus(
  user: AuthenticatedUser,
  id: string
) {
  const metadata = await requireUploadMetadata(user, id)
  const [storage, committed] = await Promise.all([
    getUploadStorage(metadata),
    prisma.file.findFirst({
      where: { userId: user.id, path: metadata.fileKey },
    }),
  ])

  const maxPartSize =
    storage.kind === 'local' ? LOCAL_MAX_PART_BYTES : S3_PROXY_MAX_PART_BYTES
  const directMax =
    storage.kind === 's3' ? { directMaxPartSize: S3_DIRECT_MAX_PART_BYTES } : {}
  const effectiveOptions = effectiveOptionsSummary(metadata)

  const recordedByPart = new Map<number, RecordedPart>()
  for (const [num, info] of Object.entries(metadata.parts ?? {})) {
    const partNumber = Number(num)
    if (Number.isInteger(partNumber) && partNumber >= 1 && info?.etag) {
      recordedByPart.set(partNumber, info)
    }
  }

  const recordedParts = () =>
    [...recordedByPart.entries()]
      .map(([PartNumber, info]) => ({
        PartNumber,
        ETag: info.etag,
        size: info.size,
        ...(info.sha256 && { sha256: info.sha256 }),
      }))
      .sort((a, b) => a.PartNumber - b.PartNumber)

  const completedStatus = (file: NonNullable<typeof committed>) => ({
    uploadId: id,
    filename: metadata.filename,
    size: metadata.totalSize,
    ...(metadata.partSize !== undefined && { partSize: metadata.partSize }),
    storageProvider: storage.kind,
    maxPartSize,
    ...directMax,
    expiresAt: new Date(
      metadata.lastActivity + CHUNK_SESSION_TTL_MS
    ).toISOString(),
    completed: true as const,
    parts: recordedParts(),
    file: uploadLinks(file, user),
    effectiveOptions,
  })

  if (committed) return completedStatus(committed)

  let storageParts: {
    PartNumber: number
    ETag: string
    size: number
    sha256?: string
  }[]
  if (storage.listUploadedParts) {
    try {
      const listed = await storage.listUploadedParts(
        metadata.fileKey,
        metadata.s3UploadId
      )
      storageParts = listed.map((part) => {
        const rec = recordedByPart.get(part.PartNumber)
        return {
          ...part,
          ...(rec?.sha256 && rec.etag === part.ETag
            ? { sha256: rec.sha256 }
            : {}),
        }
      })
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'name' in error
          ? String((error as { name: unknown }).name)
          : ''
      if (code === 'NoSuchUpload') {
        const finishedNow = await withUploadLock(id, (tx) =>
          tx.file.findFirst({
            where: { userId: user.id, path: metadata.fileKey },
          })
        )
        if (finishedNow) return completedStatus(finishedNow)
        throw new UploadError('Upload not found.', 404)
      }
      loggers.files.warn(
        'Could not list multipart parts from storage; falling back to session metadata',
        { error: error instanceof Error ? error.message : String(error) }
      )
      storageParts = recordedParts()
    }
  } else {
    storageParts = recordedParts()
  }

  const touched = await touchUploadSession(user, id)
  return {
    uploadId: id,
    filename: touched.filename,
    size: touched.totalSize,
    ...(touched.partSize !== undefined && { partSize: touched.partSize }),
    storageProvider: storage.kind,
    maxPartSize,
    ...directMax,
    expiresAt: new Date(
      touched.lastActivity + CHUNK_SESSION_TTL_MS
    ).toISOString(),
    completed: false as const,
    parts: storageParts,
    effectiveOptions,
  }
}

const completeSchema = requestFields({
  ...uploadRequestOptionFields,
  uploadId: z.string().optional(),
  parts: z
    .array(
      z.strictObject({
        ETag: z.string().min(1).max(512),
        PartNumber: z.number().int().min(1).max(10000),
      })
    )
    .min(1)
    .max(10000),
})

/**
 * Stops an upload someone cancelled: Flare forgets the session, then the
 * storage forgets the parts. An upload whose file already exists is
 * finished, and stays.
 */
export async function abandonChunkUpload(user: AuthenticatedUser, id: string) {
  const metadata = await requireUploadMetadata(user, id)
  const path = metadataPath(id)
  // Under the completion lock, so a completion can't run alongside.
  await withUploadLock(id, async (transaction) => {
    const fresh = await requireUploadMetadata(user, id, transaction)
    const committed = await transaction.file.findFirst({
      where: { userId: user.id, path: fresh.fileKey },
      select: { id: true },
    })
    if (committed)
      throw new UploadError('This upload has already finished.', 409)
    await unlink(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
  })
  await abortUploadSessionStorage(metadata)
}

/** How long an upload's lock is waited for, and then held, at most while nothing is put together. */
const LOCK_MS = 120_000
/** The slowest storage that parts are still put together on: 10 MiB a second. */
const JOIN_BYTES_PER_MS = (10 * 1024 * 1024) / 1000

/**
 * How long putting a file of this size together may hold its upload's lock.
 * Local storage copies every byte of it. A lock that ended before that would
 * let another request at the same parts.
 */
export const joinTime = (size: number) =>
  LOCK_MS + Math.ceil(size / JOIN_BYTES_PER_MS)

/** The uploads this process is putting together now. */
const joining = new Map<string, Promise<File>>()

/**
 * Does something with an upload that nothing else may happen to meanwhile, in
 * any application process. While this one puts the upload together its lock is
 * taken, for as long as a large file takes. Whoever comes then waits for that
 * without a database connection: a few reloads of a page would use them up.
 */
export async function withUploadLock<T>(
  id: string,
  action: (transaction: Prisma.TransactionClient) => Promise<T>,
  time?: number
): Promise<T> {
  // react-doctor-disable-next-line react-doctor/async-await-in-loop -- a join that failed may have been started again
  while (joining.has(id)) await joining.get(id)?.catch(() => {})
  return holdUploadLock(id, action, time)
}

/** Whether PostgreSQL gave up waiting for a lock (`lock_not_available`). */
const lockTimedOut = (error: unknown) =>
  (error as { meta?: { code?: unknown } } | null)?.meta?.code === '55P03'

/**
 * The lock itself, for `withUploadLock` and for what puts the upload together:
 * waited for as long as `time`, and then held as long. The transaction may
 * take both. Ending with the wait, it would only say that it has ended.
 */
async function holdUploadLock<T>(
  id: string,
  action: (transaction: Prisma.TransactionClient) => Promise<T>,
  time = LOCK_MS
): Promise<T> {
  const postAborts: UploadMetadata[] = []
  try {
    return await prisma.$transaction(
      async (tx) => {
        lockPostAborts.set(tx, postAborts)
        await lockUploadSession(tx, id, time)
        return action(tx)
      },
      { timeout: 2 * time, maxWait: 10000 }
    )
  } catch (error) {
    if (lockTimedOut(error))
      throw new HttpError(
        503,
        'This file is still being put together. Try again in a minute.',
        { headers: { 'Retry-After': '60' }, cause: error }
      )
    throw error
  } finally {
    await Promise.all(
      postAborts.map((metadata) => abortUploadSessionStorage(metadata))
    )
  }
}

export async function completeChunkUpload(
  user: AuthenticatedUser,
  id: string,
  body: unknown
) {
  const {
    parts,
    uploadId: _uploadId,
    ...overrides
  } = parseInput(completeSchema, body)
  if (new Set(parts.map((part) => part.PartNumber)).size !== parts.length)
    throw new UploadError('Duplicate upload part.')
  const metadata = await requireUploadMetadata(user, id)
  const initial =
    metadata.options ??
    (await resolveUploadOptions(user, {
      visibility: metadata.visibility,
      password: metadata.password,
    }))
  const file = await assembleChunkUpload(user, id, metadata, {
    parts,
    options: applyUploadOverrides(user, initial, overrides),
    passwordHash:
      overrides.password !== undefined ? undefined : metadata.passwordHash,
  })
  return uploadLinks(file, user)
}

type Assembly = {
  parts: readonly { ETag: string; PartNumber: number }[]
  options: ResolvedUploadOptions
} & Pick<
  Parameters<typeof finalizeUpload>[0],
  'passwordHash' | 'authorize' | 'fileInto' | 'published' | 'byAgent'
>

/**
 * Puts a session's parts together and publishes the file, once: a request
 * that finds it published answers the same file. One that comes while it is
 * being put together, as senders whose proxy gave up waiting do, waits for
 * that and holds no database connection of its own. `assembly` holds what the
 * caller adds to the transaction that publishes the file.
 */
export async function assembleChunkUpload(
  user: AuthenticatedUser,
  id: string,
  metadata: UploadMetadata,
  assembly: Assembly
): Promise<File> {
  const running = joining.get(id)
  if (running) return running
  const join = joinParts(user, id, metadata, assembly).finally(() =>
    joining.delete(id)
  )
  joining.set(id, join)
  return join
}

async function joinParts(
  user: AuthenticatedUser,
  id: string,
  metadata: UploadMetadata,
  { parts, options, ...publishing }: Assembly
): Promise<File> {
  // Resolve the provider before entering the lock: its lazy initialization reads
  // configuration through the global client, which may have only one connection.
  const storage = await getUploadStorage(metadata)
  const time = joinTime(metadata.totalSize)
  const published = (tx: Prisma.TransactionClient) =>
    tx.file.findFirst({ where: { userId: user.id, path: metadata.fileKey } })
  let started = false
  let joined = false
  try {
    const result = await holdUploadLock(
      id,
      async (transaction) => {
        await requireUploadMetadata(user, id, transaction, metadata.transfer)
        const existing = await published(transaction)
        if (existing) return { file: existing, created: false }
        started = true
        await storage.completeMultipartUpload(
          metadata.fileKey,
          metadata.s3UploadId,
          [...parts].sort((a, b) => a.PartNumber - b.PartNumber)
        )
        joined = true
        const deadline = AbortSignal.timeout(60_000)
        const size = await storage.getFileSize(metadata.fileKey, deadline)
        if (size !== metadata.totalSize)
          throw new UploadError(
            'Uploaded size does not match the declared file size.'
          )
        const file = await finalizeUpload({
          user,
          storage,
          transaction,
          filePath: metadata.fileKey,
          urlPath: metadata.urlPath,
          displayName: metadata.filename,
          mimeType: metadata.mimeType,
          size,
          options,
          signal: deadline,
          ...publishing,
        })
        return { file, created: true }
      },
      time
    )
    if (result.created) enqueueUploadProcessing(result.file)
    // Retain the bounded session briefly so a lost completion response can retry.
    return result.file
  } catch (error) {
    const committed = await published(prisma)
    if (committed) return committed
    if (!started) throw error
    // The lock went with the transaction, which may have ended before this
    // did, so another request may be at the same upload. Under the lock again,
    // no file means that none was published and none is about to be.
    const late = await holdUploadLock(
      id,
      async (tx) => {
        const row = await published(tx)
        if (row) return row
        await storage.deleteFile(metadata.fileKey).catch(() => {})
        // The parts are gone as well: joined just now, or by a server that
        // stopped before it could publish the file.
        if (joined || partsAreGone(error)) {
          await forgetChunkUpload(id, metadata)
          if (!joined && metadata.transfer)
            lockPostAborts.get(tx)?.push(metadata)
        }
        return null
      },
      time
    ).catch(() => null)
    if (late) return late
    throw error
  }
}
