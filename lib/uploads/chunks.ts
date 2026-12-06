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
import { UploadRefused, checkUpload } from '@/lib/plugins/uploads'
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
const cleanupTimer = setInterval(async () => {
  try {
    for (const name of await readdir(TEMP_DIR)) {
      if (!/^meta-[a-z0-9]+$/.test(name)) continue
      try {
        const path = safeJoin(TEMP_DIR, name)
        const metadata = JSON.parse(
          await readFile(path, 'utf8')
        ) as UploadMetadata
        if (Date.now() - metadata.lastActivity > 3_600_000)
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
export interface UploadMetadata {
  fileKey: string
  filename: string
  mimeType: string
  totalSize: number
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
    if (Date.now() - value.lastActivity > 3_600_000) {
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
})

export async function initializeChunkUpload(
  req: Request,
  user: AuthenticatedUser
) {
  const {
    filename: requestedName,
    mimeType,
    size,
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
  const s3UploadId = await storage.initializeMultipartUpload(
    destination.filePath,
    mimeType
  )
  const uploadId = randomUUID().replace(/-/g, '')
  const passwordHash = await hashFilePassword(options.password)
  await saveUploadMetadata(uploadId, {
    fileKey: destination.filePath,
    filename: destination.displayName,
    mimeType,
    totalSize: size,
    userId: user.id,
    visibility: options.visibility,
    password: null,
    passwordHash,
    lastActivity: Date.now(),
    urlPath: destination.urlPath,
    s3UploadId,
    options: { ...options, password: null },
    storageFingerprint: await fingerprint(),
    storageTarget: captureStorageTarget(storage),
  })
  return { uploadId, fileKey: destination.filePath }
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
  // A retried completion answers with the file it already made, without
  // checking the upload again.
  const finished = await prisma.file.findFirst({
    where: { userId: user.id, path: metadata.fileKey },
  })
  if (finished) return uploadLinks(finished, user)
  // Plugins check the upload before the lock is taken, from what it was
  // started with; its type and size are checked against the bytes after.
  const plugins = await checkUpload({
    userId: user.id,
    name: metadata.filename,
    type: metadata.mimeType,
    size: metadata.totalSize,
    options,
    hasPassword: Boolean(
      overrides.password !== undefined
        ? options.password
        : metadata.passwordHash
    ),
  })
  if (plugins.refusal !== undefined) {
    await abandonChunkUpload(user, id).catch((error) =>
      loggers.files.warn('Could not remove a refused chunked upload', {
        error: error instanceof Error ? error.message : String(error),
      })
    )
    throw new UploadRefused(plugins.refusal)
  }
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
        plugins,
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
