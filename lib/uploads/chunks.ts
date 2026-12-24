import type { Prisma } from '@prisma/client'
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
import { parseInput, readJson } from '@/lib/http/request'
import { loggers } from '@/lib/logger'
import { safeJoin, validatePathSegment } from '@/lib/security/paths'
import { getStorageProvider } from '@/lib/storage'
import { getStorageProviderForTarget } from '@/lib/storage/target-provider'
import {
  captureStorageTarget,
  parseStorageTarget,
  sameStorageTarget,
} from '@/lib/storage/targets'
import type { StorageTarget } from '@/lib/storage/targets'

import { assertFits, uploadCapacity } from './capacity'
import { uploadDisplayName } from './display-name'
import {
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

/**
 * Removes the sessions nobody touched for 24 hours and frees their parts. A
 * session that can't be read or locked is left alone.
 */
export async function sweepExpiredSessions(deadline = Infinity) {
  const removed: string[] = []
  let failed = 0
  // The directory is created on the first chunk upload.
  for (const name of await readdir(TEMP_DIR).catch(() => [])) {
    if (Date.now() >= deadline) break
    if (!/^meta-[a-z0-9]+$/.test(name)) continue
    const metadata = await readUploadMetadataFile(
      safeJoin(TEMP_DIR, name)
    ).catch(() => null)
    const expired =
      metadata && Date.now() - metadata.lastActivity > CHUNK_SESSION_TTL_MS
    if (!expired) continue
    const id = name.slice('meta-'.length)
    try {
      const { active, freed } = await forgetExpiredSession(id)
      if (!freed) failed++
      else if (!active) removed.push(id)
    } catch {
      failed++
    }
  }
  return { removed, failed }
}

const cleanupTimer = setInterval(sweepExpiredSessions, 3_600_000)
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

/** Resolves to whether the parts were freed. */
async function abortUploadSessionStorage(metadata: UploadMetadata) {
  try {
    const target = parseStorageTarget(metadata.storageTarget)
    if (!target) return false
    const storage = await getStorageProviderForTarget(target)
    await storage.abortMultipartUpload(metadata.fileKey, metadata.s3UploadId)
    return true
  } catch (error) {
    // Finished or already aborted, so storage holds no parts.
    if (error instanceof Error && error.name === 'NoSuchUpload') return true
    loggers.files.warn('Could not abort an abandoned chunked upload', {
      error: error instanceof Error ? error.message : String(error),
    })
    return false
  }
}

const lockPostAborts = new WeakMap<Prisma.TransactionClient, UploadMetadata[]>()

/**
 * Re-reads and removes an expired session under `withUploadLock(id)` so an
 * expiry sweep can never race an in-flight completion or destroy a freshly
 * touched session. Storage parts are aborted only after the lock releases.
 */
async function forgetExpiredSession(id: string) {
  const path = metadataPath(id)
  const { active, abandoned } = await withUploadLock(id, async (tx) => {
    const fresh = await readUploadMetadataFile(path)
    if (!fresh) return { active: null }
    if (Date.now() - fresh.lastActivity <= CHUNK_SESSION_TTL_MS)
      return { active: fresh }
    const finished = await tx.file.findFirst({
      where: { userId: fresh.userId, path: fresh.fileKey },
      select: { id: true },
    })
    await unlink(path).catch(() => {})
    return { active: null, abandoned: finished ? undefined : fresh }
  })
  return {
    active,
    freed: !abandoned || (await abortUploadSessionStorage(abandoned)),
  }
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
    if (!transaction) return (await forgetExpiredSession(id)).active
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

export async function requireUploadMetadata(
  user: AuthenticatedUser,
  id: string,
  transaction?: Prisma.TransactionClient
) {
  const metadata = await getUploadMetadata(id, transaction)
  if (!metadata || metadata.userId !== user.id)
    throw new UploadError('Upload not found.', 404)
  if (
    user.apiToken?.profileId &&
    metadata.options?.profileId !== user.apiToken.profileId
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
          !matchesSettingValue(tokenOptions[key], metadata.options?.[key])
        )
          throw new UploadError(
            'This token cannot access this upload session.',
            403
          )
      }
    }
  }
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
    hashFilePassword(options.password),
    fingerprint(),
  ])
  // react-doctor-disable-next-line react-doctor/server-sequential-independent-await -- must not open an S3 multipart upload before password hashing and storage fingerprinting succeed
  const s3UploadId = await storage.initializeMultipartUpload(
    destination.filePath,
    mimeType
  )
  const uploadId = randomUUID().replace(/-/g, '')
  const now = Date.now()
  try {
    await saveUploadMetadata(uploadId, {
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
      lastActivity: now,
      urlPath: destination.urlPath,
      s3UploadId,
      options: { ...options, password: null },
      storageFingerprint,
      storageTarget: captureStorageTarget(storage),
    })
  } catch (error) {
    await storage
      .abortMultipartUpload(destination.filePath, s3UploadId)
      .catch(() => {})
    throw error
  }
  return {
    uploadId,
    fileKey: destination.filePath,
    storageProvider: storage.kind,
    maxPartSize:
      storage.kind === 'local' ? LOCAL_MAX_PART_BYTES : S3_PROXY_MAX_PART_BYTES,
    ...(storage.kind === 's3' && {
      directMaxPartSize: S3_DIRECT_MAX_PART_BYTES,
    }),
    expiresAt: new Date(now + CHUNK_SESSION_TTL_MS).toISOString(),
  }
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
      const fresh = await requireUploadMetadata(user, id, transaction)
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
  try {
    const storage = await getUploadStorage(metadata)
    await storage.abortMultipartUpload(metadata.fileKey, metadata.s3UploadId)
  } catch (error) {
    loggers.files.warn('Could not abort a cancelled chunked upload', {
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

/** Serialize assembly across both completion routes and all application processes. */
export async function withUploadLock<T>(
  id: string,
  action: (transaction: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  const postAborts: UploadMetadata[] = []
  try {
    return await prisma.$transaction(
      async (tx) => {
        lockPostAborts.set(tx, postAborts)
        await lockUploadSession(tx, id)
        return action(tx)
      },
      { timeout: 120000, maxWait: 10000 }
    )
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
  const options = applyUploadOverrides(user, initial, overrides)
  // Resolve the provider before entering the lock: its lazy initialization reads
  // configuration through the global client, which may have only one connection.
  const storage = await getUploadStorage(metadata)
  let assembled = false
  let cleaned = false
  try {
    const result = await withUploadLock(id, async (transaction) => {
      await requireUploadMetadata(user, id, transaction)
      const existing = await transaction.file.findFirst({
        where: { userId: user.id, path: metadata.fileKey },
      })
      if (existing) return { file: existing, created: false }
      try {
        assembled = true
        await storage.completeMultipartUpload(
          metadata.fileKey,
          metadata.s3UploadId,
          [...parts].sort((a, b) => a.PartNumber - b.PartNumber)
        )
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
          passwordHash:
            overrides.password !== undefined
              ? undefined
              : metadata.passwordHash,
        })
        return { file, created: true }
      } catch (innerError) {
        // Still inside `withUploadLock(id)`, and the transaction will roll back:
        // remove the assembled object before releasing the lock.
        if (assembled) {
          await storage.deleteFile(metadata.fileKey).catch(() => {})
          cleaned = true
        }
        throw innerError
      }
    })
    if (result.created) enqueueUploadProcessing(result.file)
    // Retain the bounded session briefly so a lost completion response can retry.
    return uploadLinks(result.file, user)
  } catch (error) {
    const committed = await prisma.file.findFirst({
      where: { userId: user.id, path: metadata.fileKey },
    })
    if (committed) return uploadLinks(committed, user)
    // Only clean up if this request assembled the object and failed after the
    // inner callback (e.g. transaction commit failed), under the upload lock so
    // a concurrent completer's in-flight object is never deleted.
    if (assembled && !cleaned) {
      const committedUnderLock = await withUploadLock(id, async (tx) => {
        const row = await tx.file.findFirst({
          where: { userId: user.id, path: metadata.fileKey },
        })
        if (row) return row
        await storage.deleteFile(metadata.fileKey).catch(() => {})
        return null
      }).catch(() => null)
      if (committedUnderLock) return uploadLinks(committedUnderLock, user)
    }
    throw error
  }
}
