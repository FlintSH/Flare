import type { File, Prisma } from '@prisma/client'
import { randomUUID } from 'node:crypto'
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
import { startIntervalWorker } from '@/lib/runtime/interval-worker'
import { safeJoin, validatePathSegment } from '@/lib/security/paths'
import { getStorageProvider } from '@/lib/storage'
import type { StorageProvider } from '@/lib/storage'
import { isMissingObject } from '@/lib/storage/missing'
import {
  LocalStorageProvider,
  removeAbandonedParts,
} from '@/lib/storage/providers/local'
import { getStorageProviderForTarget } from '@/lib/storage/target-provider'
import {
  parseStorageTarget,
  s3StorageTarget,
  sameStorageTarget,
} from '@/lib/storage/targets'
import type { StorageTarget } from '@/lib/storage/targets'

import { assertFits, uploadCapacity } from './capacity'
import { MAX_UPLOAD_PARTS, PROXY_MAX_PART_BYTES } from './defaults'
import { uploadDisplayName } from './display-name'
import { uploadLinks } from './links'
import {
  UploadError,
  applyUploadOverrides,
  requestUploadOptions,
  resolveUploadOptions,
  sameOption,
  tokenFixesUploads,
  tokenUploadOptions,
} from './options'
import {
  type ResolvedUploadOptions,
  UPLOAD_SETTING_KEYS,
  uploadRequestOptionFields,
} from './schema'

/** Every start loads this file for its cleanup, and publishing takes large packages. */
const loadPublishing = () => import('./finalize')

const TEMP_DIR = join(process.cwd(), 'tmp', 'uploads')
/** Keep paused or interrupted chunk sessions resumable for 24 hours of inactivity. */
export const CHUNK_SESSION_TTL_MS = 24 * 60 * 60 * 1000
/** Local part uploads stream directly to disk, so parts up to 1 GiB use negligible RAM. */
export const LOCAL_MAX_PART_BYTES = 1024 * 1024 * 1024
/** Browser direct-to-S3 presigned PUT part ceiling (10,000 parts easily covers 5 TiB). */
export const S3_DIRECT_MAX_PART_BYTES = 1024 * 1024 * 1024

/**
 * Removes the sessions nobody touched for 24 hours and frees their parts. A
 * session that can't be read or locked is left alone.
 */
export async function sweepExpiredSessions(deadline = Infinity) {
  const removed: string[] = []
  let failed = 0
  const warn = (session: string, error: unknown) =>
    loggers.files.warn('Could not clean up a chunked upload', {
      session,
      error,
    })
  // The directory is created on the first chunk upload.
  for (const name of await readdir(TEMP_DIR).catch(() => [])) {
    if (Date.now() >= deadline) break
    if (!/^meta-[a-z0-9]+$/.test(name)) continue
    const metadata = await readUploadMetadataFile(
      safeJoin(TEMP_DIR, name)
    ).catch((error) => warn(name, error))
    if (!metadata || !expired(metadata)) continue
    const id = name.slice('meta-'.length)
    try {
      const { active, freed } = await forgetExpiredSession(id)
      if (!freed) failed++
      else if (!active) removed.push(id)
    } catch (error) {
      warn(name, error)
      failed++
    }
  }
  return { removed, failed }
}

/** Frees local parts whose session is gone, as after a container was replaced. */
export async function sweepAbandonedParts() {
  const known = new Set<string>()
  const names = await readdir(TEMP_DIR).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    }
  )
  for (const name of names) {
    if (!/^meta-[a-z0-9]+$/.test(name)) continue
    // One that can't be read ends the sweep: nobody knows which parts it has.
    const metadata = await readUploadMetadataFile(safeJoin(TEMP_DIR, name))
    if (!metadata) continue
    if (typeof metadata.s3UploadId !== 'string')
      throw new Error(`The upload session ${name} is damaged`)
    known.add(metadata.s3UploadId)
  }
  await removeAbandonedParts(known, CHUNK_SESSION_TTL_MS)
}

export function startUploadCleanupWorker() {
  return startIntervalWorker({
    key: 'upload-cleanup',
    everyMs: 3_600_000,
    firstRunAfterMs: 5_000,
    logger: loggers.files,
    failure: 'Could not clean up unfinished uploads; retrying on the next run.',
    run: async () => {
      await sweepExpiredSessions()
      await sweepAbandonedParts()
    },
  })
}

const expired = ({ lastActivity }: UploadMetadata) =>
  Date.now() - lastActivity > CHUNK_SESSION_TTL_MS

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

/**
 * The expired session tells the next sweep what to retry if storage fails.
 * Only forget it after both the joined object and the parts are gone.
 */
async function discardAbandonedUpload(path: string, metadata: UploadMetadata) {
  const target = parseStorageTarget(metadata.storageTarget)
  try {
    if (target) {
      const storage = await getStorageProviderForTarget(target)
      const [object, parts] = await Promise.allSettled([
        storage.deleteFile(metadata.fileKey),
        storage.abortMultipartUpload(metadata.fileKey, metadata.s3UploadId),
      ])
      if (object.status === 'rejected' && !isMissingObject(object.reason))
        throw object.reason
      if (parts.status === 'rejected' && parts.reason?.name !== 'NoSuchUpload')
        throw parts.reason
    }
  } catch (error) {
    loggers.files.warn('Could not abort an abandoned chunked upload', {
      error,
    })
    return false
  }
  // Another sweep may have finished it too. Old sessions without a target
  // cannot be retried against a known location.
  await unlink(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  return target !== null
}

/**
 * Re-reads an expired session under `withUploadLock(id)` so an
 * expiry sweep can never race an in-flight completion or destroy a freshly
 * touched session. Storage parts are aborted only after the lock releases.
 */
async function forgetExpiredSession(id: string) {
  const path = metadataPath(id)
  const { active, abandoned } = await withUploadLock(id, async (tx) => {
    const fresh = await readUploadMetadataFile(path)
    if (!fresh) return { active: false }
    if (!expired(fresh)) return { active: true }
    const finished = await tx.file.findFirst({
      where: { userId: fresh.userId, path: fresh.fileKey },
      select: { id: true },
    })
    if (finished) await unlink(path)
    return { active: false, abandoned: finished ? undefined : fresh }
  })
  return {
    active,
    freed: !abandoned || (await discardAbandonedUpload(path, abandoned)),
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
  localPartVersions?: Record<string, number>
  /** Snapshot taken right before a local join so crash recovery only trusts unchanged parts. */
  joiningPartVersions?: Record<string, number>
  joiningParts?: Record<string, RecordedPart>
  /** A local join runs outside the publication lock. Both providers consume the parts. */
  assembly?: 'joining' | 'joined'
  /** After commit the session can only return this file, never create another. */
  publishedFileId?: string
  userId: string
  visibility: 'PUBLIC' | 'PRIVATE'
  password: string | null
  passwordHash?: string | null
  lastActivity: number
  urlPath: string
  s3UploadId: string
  options?: ResolvedUploadOptions
  storageTarget?: StorageTarget
}

const storageChanged = () =>
  new UploadError(
    'Storage changed during this upload. Please start a new upload.',
    409
  )

/** A multipart ID belongs to the backend that started it, so a storage change ends the upload. */
export async function getUploadStorage(metadata: UploadMetadata) {
  const target = parseStorageTarget(metadata.storageTarget)
  const storage = await getStorageProvider()
  if (!target || !sameStorageTarget(target, storage.target))
    throw storageChanged()
  return storage
}

function verifiedLocalParts(
  metadata: UploadMetadata,
  snapshotParts = metadata.joiningParts,
  snapshotVersions = metadata.joiningPartVersions,
  requested?: { ETag: string; PartNumber: number }[]
): Record<string, RecordedPart> {
  if (!snapshotParts || !snapshotVersions) return {}
  const requestedEtags = requested
    ? new Map(requested.map(({ PartNumber: n, ETag }) => [String(n), ETag]))
    : null
  const verified: Record<string, RecordedPart> = {}
  for (const [part, joined] of Object.entries(snapshotParts)) {
    if (requestedEtags && requestedEtags.get(part) !== joined.etag) continue
    const current = metadata.parts?.[part]
    if (
      current &&
      current.etag === joined.etag &&
      current.sha256 === joined.sha256 &&
      snapshotVersions[part] === metadata.localPartVersions?.[part]
    ) {
      verified[part] = current
    }
  }
  return verified
}

export async function getUploadMetadata(
  id: string
): Promise<UploadMetadata | null> {
  const metadata = await readUploadMetadataFile(metadataPath(id))
  if (!metadata || expired(metadata)) return null
  // Local storage moves the joined file into place before PostgreSQL can
  // take the publication lock. The process may stop between those two steps.
  if (
    metadata.assembly === 'joining' &&
    metadata.storageTarget?.provider === 'local'
  ) {
    const object = await new LocalStorageProvider().getObjectInfo(
      metadata.fileKey
    )
    if (object && !object.isSymlink) {
      metadata.assembly = 'joined'
      // Assembly stopped before `recordAssembly` could run. Keep only parts
      // from the pre-join snapshot whose version, ETag, and digest stayed
      // unchanged while storage was copying bytes.
      metadata.parts = verifiedLocalParts(metadata)
      delete metadata.joiningPartVersions
      delete metadata.joiningParts
    }
  }
  return metadata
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
  db: Pick<Prisma.TransactionClient, 'file'> = prisma
) {
  const metadata = await getUploadMetadata(id)
  if (!metadata || metadata.userId !== user.id)
    throw new UploadError('Upload not found.', 404)
  if (
    metadata.publishedFileId &&
    !(await db.file.findFirst({
      where: {
        id: metadata.publishedFileId,
        userId: user.id,
        path: metadata.fileKey,
      },
      select: { id: true },
    }))
  )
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
          !sameOption(tokenOptions[key], metadata.options?.[key])
        )
          throw new UploadError(
            'This token cannot access this upload session.',
            403
          )
      }
    }
  }
  return metadata
}

const initSchema = z.strictObject({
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
  const { prepareUploadDestination } = await loadPublishing()
  const [destination, storage] = await Promise.all([
    prepareUploadDestination(user, filename, options),
    getStorageProvider(),
  ])
  const largestPartCap =
    storage.kind === 'local' ? LOCAL_MAX_PART_BYTES : S3_DIRECT_MAX_PART_BYTES
  if (size > largestPartCap * MAX_UPLOAD_PARTS) {
    throw new UploadError(
      'This file exceeds the maximum supported multipart upload size.',
      413
    )
  }
  if (partSize !== undefined && Math.ceil(size / partSize) > MAX_UPLOAD_PARTS) {
    throw new UploadError(
      'Part size is too small for this file size (maximum 10,000 parts).'
    )
  }
  const passwordHash = await hashFilePassword(options.password)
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
      storageTarget: storage.target,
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
      storage.kind === 'local' ? LOCAL_MAX_PART_BYTES : PROXY_MAX_PART_BYTES,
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
  return withUploadLock(id, async (tx) => {
    const metadata = await requireUploadMetadata(user, id, tx)
    metadata.lastActivity = Date.now()
    await saveUploadMetadata(id, metadata)
    return metadata
  })
}

/**
 * Records the pre-join local part versions and digests right before storage
 * starts copying bytes. A concurrent join never overwrites an existing
 * snapshot with newer replacement versions.
 */
async function beginLocalJoin(
  user: AuthenticatedUser,
  id: string,
  parts: { ETag: string; PartNumber: number }[]
): Promise<UploadMetadata> {
  return withUploadLock(id, async (tx) => {
    const metadata = await requireUploadMetadata(user, id, tx)
    if (metadata.assembly === 'joined') {
      metadata.lastActivity = Date.now()
      await saveUploadMetadata(id, metadata)
      return metadata
    }
    if (metadata.assembly !== 'joining') {
      metadata.assembly = 'joining'
      metadata.joiningPartVersions = { ...metadata.localPartVersions }
      const snapshot: Record<string, RecordedPart> = {}
      for (const { PartNumber: number, ETag } of parts) {
        const part = metadata.parts?.[number]
        if (part?.etag === ETag) snapshot[number] = { ...part }
      }
      metadata.joiningParts = snapshot
    } else {
      metadata.joiningParts = verifiedLocalParts(
        metadata,
        metadata.joiningParts,
        metadata.joiningPartVersions,
        parts
      )
    }
    metadata.lastActivity = Date.now()
    await saveUploadMetadata(id, metadata)
    return metadata
  })
}

export function assertAcceptsParts(metadata: UploadMetadata) {
  if (metadata.publishedFileId)
    throw new UploadError('This upload is already complete.', 409)
  if (metadata.assembly === 'joined')
    throw new UploadError(
      'The parts are already joined. Retry completion.',
      409
    )
}

export async function partUploadUrl(
  user: AuthenticatedUser,
  id: string,
  part: number
) {
  const metadata = await requireUploadMetadata(user, id)
  assertAcceptsParts(metadata)
  const storage = await getUploadStorage(metadata)
  const url = await storage.getPresignedPartUploadUrl(
    metadata.fileKey,
    metadata.s3UploadId,
    part
  )
  assertAcceptsParts(await touchUploadSession(user, id))
  return url
}

/**
 * Same-size local writes have the same ETag. Retire the old digest before
 * replacing its bytes, even if neither request initially saw the other.
 * The stream is closed. Only the final rename or unlink needs the lock.
 */
export async function replaceLocalPart(
  user: AuthenticatedUser,
  id: string,
  partNumber: number,
  initialMetadata: UploadMetadata,
  install: () => Promise<void>
) {
  let version = 0
  await updatePartRecord(user, id, initialMetadata, async (fresh) => {
    const versions = (fresh.localPartVersions ??= {})
    version = (versions[partNumber] ?? 0) + 1
    versions[partNumber] = version
    delete fresh.parts?.[partNumber]?.sha256
    await saveUploadMetadata(id, fresh)
    await install()
  })
  return version
}

export function recordUploadedPart(
  user: AuthenticatedUser,
  id: string,
  partNumber: number,
  etag: string,
  size: number,
  initialMetadata: UploadMetadata,
  sha256?: string,
  version = 0
): Promise<void> {
  return updatePartRecord(user, id, initialMetadata, async (fresh) => {
    // A later replacement has already installed its bytes.
    if ((fresh.localPartVersions?.[partNumber] ?? 0) !== version) return
    const previous = fresh.parts?.[partNumber]
    // Two unversioned local writes with different hashes are ambiguous.
    if (
      !version &&
      initialMetadata.storageTarget?.provider === 'local' &&
      previous?.etag === etag &&
      previous.sha256 !== sha256
    )
      sha256 = undefined
    fresh.parts = {
      ...fresh.parts,
      [partNumber]: { etag, size, ...(sha256 && { sha256 }) },
    }
    fresh.lastActivity = Date.now()
    await saveUploadMetadata(id, fresh)
  })
}

/**
 * A part streams outside the session lock. If the session was abandoned
 * or completed meanwhile, refuse the late part and remove any stray local
 * part directory.
 */
async function updatePartRecord(
  user: AuthenticatedUser,
  id: string,
  initialMetadata: UploadMetadata,
  update: (fresh: UploadMetadata) => Promise<void>
): Promise<void> {
  let alreadyComplete = false
  try {
    await withUploadLock(id, async (transaction) => {
      const fresh = await requireUploadMetadata(user, id, transaction)
      if (fresh.assembly === 'joined' || fresh.publishedFileId) {
        alreadyComplete = true
        assertAcceptsParts(fresh)
      }
      if (
        await transaction.file.findFirst({
          where: { userId: user.id, path: fresh.fileKey },
          select: { id: true },
        })
      ) {
        alreadyComplete = true
        throw new UploadError('This upload is already complete.', 409)
      }
      await update(fresh)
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
  const initial = await requireUploadMetadata(user, id)
  const where = { userId: user.id, path: initial.fileKey }
  const [storage, committed] = await Promise.all([
    getUploadStorage(initial),
    prisma.file.findFirst({ where }),
  ])

  const listed =
    committed || initial.assembly === 'joined'
      ? undefined
      : await storage
          .listUploadedParts(initial.fileKey, initial.s3UploadId)
          .catch((error: unknown) => {
            if (error instanceof Error && error.name === 'NoSuchUpload')
              return null
            loggers.files.warn(
              'Could not list multipart parts from storage; falling back to session metadata',
              { error }
            )
            return undefined
          })

  // Even a nonempty listing can predate publication. Wait for the publisher
  // and take the final part hashes from the same session it finished.
  const { metadata, file } = committed
    ? { metadata: await requireUploadMetadata(user, id), file: committed }
    : await withUploadLock(id, async (tx) => {
        const metadata = await requireUploadMetadata(user, id, tx)
        const file = await tx.file.findFirst({ where })
        if (file) return { metadata, file }
        if (listed === null && metadata.assembly !== 'joined')
          throw new UploadError('Upload not found.', 404)
        metadata.lastActivity = Date.now()
        await saveUploadMetadata(id, metadata)
        return { metadata, file: null }
      })

  const recorded = metadata.parts ?? {}
  const recordedParts = () =>
    Object.entries(recorded)
      .map(([part, { etag, size, sha256 }]) => ({
        PartNumber: Number(part),
        ETag: etag,
        size,
        ...(sha256 && { sha256 }),
      }))
      .sort((a, b) => a.PartNumber - b.PartNumber)

  const status = {
    uploadId: id,
    filename: metadata.filename,
    size: metadata.totalSize,
    ...(metadata.partSize !== undefined && { partSize: metadata.partSize }),
    storageProvider: storage.kind,
    maxPartSize:
      storage.kind === 'local' ? LOCAL_MAX_PART_BYTES : PROXY_MAX_PART_BYTES,
    ...(storage.kind === 's3' && {
      directMaxPartSize: S3_DIRECT_MAX_PART_BYTES,
    }),
    expiresAt: new Date(
      metadata.lastActivity + CHUNK_SESSION_TTL_MS
    ).toISOString(),
    effectiveOptions: effectiveOptionsSummary(metadata),
  }
  if (file)
    return {
      ...status,
      completed: true as const,
      parts: recordedParts(),
      file: uploadLinks(file, user),
    }

  return {
    ...status,
    completed: false as const,
    parts:
      (metadata.assembly === 'joined' ? undefined : listed)?.map((part) => {
        const rec = recorded[part.PartNumber]
        return {
          ...part,
          ...(rec?.sha256 && rec.etag === part.ETag
            ? { sha256: rec.sha256 }
            : {}),
        }
      }) ?? recordedParts(),
  }
}

const completeSchema = z.strictObject({
  ...uploadRequestOptionFields,
  uploadId: z.string().optional(),
  parts: z
    .array(
      z.strictObject({
        ETag: z.string().min(1).max(512),
        PartNumber: z.number().int().min(1).max(MAX_UPLOAD_PARTS),
      })
    )
    .min(1)
    .max(MAX_UPLOAD_PARTS),
})

/**
 * A cancelled session expires immediately. Its storage cleanup can be
 * retried like any other expired session. A published file stays.
 */
export async function abandonChunkUpload(user: AuthenticatedUser, id: string) {
  await requireUploadMetadata(user, id)
  const path = metadataPath(id)
  // Under the session lock, so a completion can't publish alongside.
  const metadata = await withUploadLock(id, async (transaction) => {
    const fresh = await requireUploadMetadata(user, id, transaction)
    const committed = await transaction.file.findFirst({
      where: { userId: user.id, path: fresh.fileKey },
      select: { id: true },
    })
    if (committed)
      throw new UploadError('This upload has already finished.', 409)
    await saveUploadMetadata(id, { ...fresh, lastActivity: 0 })
    return fresh
  })
  await discardAbandonedUpload(path, metadata)
}

/** Serialize changes to one session across all application processes. */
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

/**
 * Completions running in this process, so a repeated request waits for the
 * first one instead of joining the parts again.
 */
const completions = new Map<string, Promise<File>>()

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
  // Counts as activity, so the session can't expire while its parts are joined.
  const metadata = await touchUploadSession(user, id)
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

  let completion = completions.get(id)
  if (!completion) {
    completion = joinAndPublish(user, id, metadata, storage, parts, {
      options,
      passwordHash:
        overrides.password !== undefined ? undefined : metadata.passwordHash,
    })
      .then(async (file) => {
        // Only a committed file closes the session. A rolled-back publication
        // still needs its joined object for the next completion attempt.
        if (!metadata.publishedFileId)
          await withUploadLock(id, async () => {
            const fresh = await getUploadMetadata(id)
            if (fresh && !fresh.publishedFileId)
              await saveUploadMetadata(id, {
                ...fresh,
                publishedFileId: file.id,
              })
          }).catch((error) => {
            loggers.files.warn('Could not mark the chunk upload complete', {
              error,
            })
          })
        return file
      })
      .finally(() => completions.delete(id))
    completions.set(id, completion)
  }
  // The session is kept a while, so a lost completion response can retry.
  return uploadLinks(await completion, user)
}

/** Joining uses the parts up, so a list that isn't complete is refused first. */
async function requireAllParts(
  metadata: UploadMetadata,
  storage: StorageProvider,
  parts: { PartNumber: number }[]
) {
  const stored = await storage
    .listUploadedParts(metadata.fileKey, metadata.s3UploadId)
    .catch((error: unknown) => {
      // S3 forgets the parts when it joins them, even if publishing failed.
      // Any other failure leaves the list unchecked. Joining could lose parts.
      if (error instanceof Error && error.name === 'NoSuchUpload') return null
      throw error
    })
  if (!stored) return
  const sizes = new Map(stored.map((part) => [part.PartNumber, part.size]))
  const missing = parts.find((part) => !sizes.has(part.PartNumber))
  const size = parts.reduce(
    (sum, part) => sum + (sizes.get(part.PartNumber) ?? 0),
    0
  )
  if (!missing && size === metadata.totalSize) return
  // An earlier attempt may have joined them without publishing the file.
  const joined = await storage.getFileSize(metadata.fileKey).catch(() => null)
  if (joined !== null) return
  throw new UploadError(
    missing
      ? `Part ${missing.PartNumber} has not arrived. Send it, then complete the upload again.`
      : `The listed parts hold ${size} bytes, but the file has ${metadata.totalSize}. Complete the upload again with all of its parts.`
  )
}

/** A proxy digest describes only the copy actually used in the join. */
async function recordAssembly(
  id: string,
  initial: UploadMetadata,
  fresh: UploadMetadata,
  parts: { ETag: string; PartNumber: number }[]
) {
  if (fresh.storageTarget?.provider === 'local') {
    fresh.parts = verifiedLocalParts(
      fresh,
      initial.joiningParts ?? initial.parts,
      initial.joiningPartVersions ?? initial.localPartVersions ?? {},
      parts
    )
  } else {
    const recorded: Record<string, RecordedPart> = {}
    for (const { PartNumber: number, ETag } of parts) {
      const part = fresh.parts?.[number]
      // A direct S3 PUT can supersede an earlier proxied part.
      if (part?.etag !== ETag) continue
      recorded[number] = part
    }
    fresh.parts = recorded
  }
  fresh.assembly = 'joined'
  delete fresh.joiningPartVersions
  delete fresh.joiningParts
  await saveUploadMetadata(id, fresh)
}

async function joinAndPublish(
  user: AuthenticatedUser,
  id: string,
  metadata: UploadMetadata,
  storage: StorageProvider,
  parts: { ETag: string; PartNumber: number }[],
  settings: {
    options: ResolvedUploadOptions
    passwordHash: string | null | undefined
  }
): Promise<File> {
  const { enqueueUploadProcessing, finalizeUpload } = await loadPublishing()
  const where = { userId: user.id, path: metadata.fileKey }
  const published = await prisma.file.findFirst({ where })
  if (published) return published
  if (metadata.assembly !== 'joined')
    await requireAllParts(metadata, storage, parts)

  // Joining fails when an earlier attempt already did it; then the finished
  // file is there and only needs publishing.
  let joinError: unknown
  const join = () =>
    storage
      .completeMultipartUpload(metadata.fileKey, metadata.s3UploadId, parts)
      .catch((error) => {
        joinError = error
      })
  // Copying a large local file takes many minutes, so it runs before the
  // transaction. A bucket joins the parts itself and forgets them at once, so
  // that stays under the lock a status request waits for.
  if (storage.kind === 'local' && metadata.assembly !== 'joined') {
    metadata = await beginLocalJoin(user, id, parts)
    if (metadata.assembly !== 'joined') await join()
  }
  const result = await withUploadLock(id, async (transaction) => {
    const existing = await transaction.file.findFirst({ where })
    if (existing) return { file: existing, created: false }
    // A previous process may have stopped between the commit and marking
    // the session complete. Bytes waiting for deletion aren't a failed join.
    if (
      await transaction.storageDeletion.findFirst({
        where: { ownerId: user.id, path: metadata.fileKey },
        select: { id: true },
      })
    )
      throw new UploadError('Upload not found.', 404)
    let fresh: UploadMetadata | undefined
    try {
      // Refuses an upload cancelled while its parts were joined.
      fresh = await requireUploadMetadata(user, id, transaction)
      if (storage.kind !== 'local' && fresh.assembly !== 'joined') await join()
      // The join survives a failed database commit. A successful join also
      // consumes the parts even if the following size check times out.
      let assembled = metadata.assembly === 'joined'
      if (!assembled && !joinError) {
        await recordAssembly(id, metadata, fresh, parts)
        assembled = true
      }
      const deadline = AbortSignal.timeout(60_000)
      const size = await storage
        .getFileSize(metadata.fileKey, deadline)
        .catch((error) => {
          throw joinError ?? error
        })
      if (size !== metadata.totalSize)
        throw new UploadError(
          'Uploaded size does not match the declared file size.'
        )
      // The storage reply may have been lost after the object was written,
      // or local recovery may have observed the placed object before saving.
      if (!assembled || fresh.assembly !== 'joined')
        await recordAssembly(id, metadata, fresh, parts)
      const file = await finalizeUpload({
        user,
        storage,
        transaction,
        filePath: metadata.fileKey,
        urlPath: metadata.urlPath,
        displayName: metadata.filename,
        mimeType: metadata.mimeType,
        size,
        signal: deadline,
        // Downloads read the active storage, which may have changed while the
        // parts were joined.
        authorize: async (tx) => {
          const { provider, s3 } = (await readConfig(tx)).settings.general
            .storage
          const active: StorageTarget =
            provider === 's3' ? s3StorageTarget(s3) : { provider }
          if (!sameStorageTarget(storage.target, active)) throw storageChanged()
        },
        ...settings,
      })
      return { file, created: true }
    } catch (error) {
      // Only a refusal gives the file up, still under the lock. After any
      // other failure, completing again publishes it.
      if (error instanceof HttpError && error.status < 500) {
        if (fresh?.assembly === 'joined')
          await saveUploadMetadata(id, { ...fresh, lastActivity: 0 })
        await storage.deleteFile(metadata.fileKey).catch(() => {})
      }
      throw error
    }
  }).catch(async (error) => {
    // The commit may have gone through although its answer was lost.
    const file = await prisma.file.findFirst({ where })
    if (!file) throw error
    return { file, created: false }
  })
  if (result.created) enqueueUploadProcessing(result.file)
  return result.file
}
