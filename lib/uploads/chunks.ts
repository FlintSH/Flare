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
} from './options'
import {
  type ResolvedUploadOptions,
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
        const metadata = JSON.parse(
          await readFile(path, 'utf8')
        ) as UploadMetadata
        if (Date.now() - metadata.lastActivity > CHUNK_SESSION_TTL_MS)
          await forgetSession(path, metadata)
      } catch {
        /* Another process may have removed the expired session. */
      }
    }
  } catch {
    /* The directory is created on the first chunk upload. */
  }
}, 3_600_000)
cleanupTimer.unref()

/**
 * Ends a session that won't be completed: its storage parts first, so an
 * abandoned upload doesn't keep costing space, then its metadata.
 */
async function forgetSession(path: string, metadata: UploadMetadata) {
  try {
    // A completed upload keeps its session a while for retries; its parts
    // became the file, so there is nothing to abort. This check runs outside
    // the completion lock on purpose: if that file was deleted since, the
    // abort below finds nothing (S3 answers NoSuchUpload, which is caught;
    // local storage removes only this upload's parts folder).
    const finished = await prisma.file.findFirst({
      where: { userId: metadata.userId, path: metadata.fileKey },
      select: { id: true },
    })
    const storage = finished ? null : await getUploadStorage(metadata)
    await storage?.abortMultipartUpload(metadata.fileKey, metadata.s3UploadId)
  } catch (error) {
    // Storage that changed or already forgot the upload has nothing to free.
    loggers.files.warn('Could not abort an abandoned chunked upload', {
      error: error instanceof Error ? error.message : String(error),
    })
  }
  await unlink(path).catch(() => {})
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
  id: string
): Promise<UploadMetadata | null> {
  if (!/^[a-z0-9]{1,100}$/.test(id)) throw new UploadError('Invalid upload ID.')
  const path = safeJoin(TEMP_DIR, `meta-${validatePathSegment(id)}`)
  try {
    const value = JSON.parse(await readFile(path, 'utf8')) as UploadMetadata
    if (Date.now() - value.lastActivity > CHUNK_SESSION_TTL_MS) {
      await forgetSession(path, value)
      return null
    }
    return value
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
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

export async function requireUploadMetadata(
  user: AuthenticatedUser,
  id: string,
  transaction?: Prisma.TransactionClient
) {
  const metadata = await getUploadMetadata(id)
  if (!metadata || metadata.userId !== user.id)
    throw new UploadError('Upload not found.', 404)
  if (
    user.apiToken?.profileId &&
    metadata.options?.profileId !== user.apiToken.profileId
  )
    throw new UploadError('This token cannot access this upload profile.', 403)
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
  const s3UploadId = await storage.initializeMultipartUpload(
    destination.filePath,
    mimeType
  )
  const uploadId = randomUUID().replace(/-/g, '')
  const passwordHash = await hashFilePassword(options.password)
  const now = Date.now()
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
    storageFingerprint: await fingerprint(),
    storageTarget: captureStorageTarget(storage),
  })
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
  try {
    await withUploadLock(id, async (transaction) => {
      const fresh = await requireUploadMetadata(user, id, transaction)
      if (
        await transaction.file.findFirst({
          where: { path: fresh.fileKey },
          select: { id: true },
        })
      )
        throw new UploadError('This upload is already complete.', 409)
      fresh.parts = {
        ...fresh.parts,
        [String(partNumber)]: { etag, size, ...(sha256 && { sha256 }) },
      }
      fresh.lastActivity = Date.now()
      await saveUploadMetadata(id, fresh)
    })
  } catch (error) {
    // If the upload was cancelled while this part was streaming to local disk,
    // clean up the recreated part directory rather than leaving an orphan.
    if (error instanceof UploadError && error.status === 404) {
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

  if (committed) {
    return {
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
      completed: true,
      parts: [] as {
        PartNumber: number
        ETag: string
        size: number
        sha256?: string
      }[],
      file: uploadLinks(committed, user),
      effectiveOptions,
    }
  }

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
      if (code === 'NoSuchUpload')
        throw new UploadError('Upload not found.', 404)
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
    completed: false,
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
  const path = safeJoin(TEMP_DIR, `meta-${validatePathSegment(id)}`)
  // Under the completion lock, so a completion can't run alongside.
  await withUploadLock(id, async (transaction) => {
    const committed = await transaction.file.findFirst({
      where: { userId: user.id, path: metadata.fileKey },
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
  return prisma.$transaction(
    async (tx) => {
      await lockUploadSession(tx, id)
      return action(tx)
    },
    { timeout: 120000, maxWait: 10000 }
  )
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
  try {
    const result = await withUploadLock(id, async (transaction) => {
      await requireUploadMetadata(user, id, transaction)
      const existing = await transaction.file.findFirst({
        where: { userId: user.id, path: metadata.fileKey },
      })
      if (existing) return { file: existing, created: false }
      await storage.completeMultipartUpload(
        metadata.fileKey,
        metadata.s3UploadId,
        parts.sort((a, b) => a.PartNumber - b.PartNumber)
      )
      const size = await storage.getFileSize(metadata.fileKey)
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
        passwordHash:
          overrides.password !== undefined ? undefined : metadata.passwordHash,
      })
      return { file, created: true }
    })
    if (result.created) enqueueUploadProcessing(result.file)
    // Retain the bounded session briefly so a lost completion response can retry.
    return uploadLinks(result.file, user)
  } catch (error) {
    const committed = await prisma.file.findFirst({
      where: { userId: user.id, path: metadata.fileKey },
    })
    if (committed) return uploadLinks(committed, user)
    await cleanupUncommittedUpload(storage, metadata.fileKey)
    throw error
  }
}
