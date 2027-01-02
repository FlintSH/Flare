import { Prisma } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { basename, extname } from 'node:path'

import { setAuditTarget } from '@/lib/audit'
import type { AuthenticatedUser } from '@/lib/auth/api-auth'
import { lockRoleChangesShared, lockUserRow } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import {
  fileExpiry,
  queueFileExpiration,
  storedExpiry,
} from '@/lib/files/expiry'
import { fileKind } from '@/lib/files/file-kind'
import { urlSafeFilename } from '@/lib/files/filename'
import { hashFilePassword } from '@/lib/files/password-hash'
import { readBoundedStream } from '@/lib/files/stream-guard'
import { expectThumbnail } from '@/lib/files/thumbnail'
import { videoPoster } from '@/lib/files/video-poster'
import { validateOwnedFolderId } from '@/lib/folders/service'
import { tokenUsable } from '@/lib/integrations/tokens'
import { enqueueFileReady } from '@/lib/integrations/webhooks'
import { loggers } from '@/lib/logger'
import { ocrQueue } from '@/lib/ocr'
import { textReadable } from '@/lib/ocr/readable'
import { EXPIRY_EFFECTS, allows } from '@/lib/permissions/actions'
import { hasPermission } from '@/lib/permissions/catalog'
import { queueUpload } from '@/lib/search/visual/indexer'
import { validateFileType } from '@/lib/security/file-validation'
import type { StorageProvider } from '@/lib/storage'
import { untilAborted } from '@/lib/storage/unanswered'
import { applyAutomaticTags, applyProfileTags } from '@/lib/tags/service'
import { TYPE_MISMATCH } from '@/lib/uploads/refusals'
import { bytesToMB } from '@/lib/utils/size'

import { assertFits, uploadCapacity } from './capacity'
import { TYPE_CHECK_BYTES } from './defaults'
import { removesLocation } from './location/preference'
import { removeStoredLocation } from './location/remove'
import { mayHaveLocation } from './location/scan'
import { UploadError } from './options'
import { findOwnedProfile } from './profiles'
import { publishState } from './publish-state'
import type { ResolvedUploadOptions } from './schema'

export async function prepareUploadDestination(
  user: AuthenticatedUser,
  filename: string,
  options: ResolvedUploadOptions
) {
  // A taken URL gets its suffix when the upload is published, under the lock.
  const urlSafeName = urlSafeFilename(filename, options.randomizeFileUrls)
  setAuditTarget({ type: 'file', name: filename })
  // Independent object keys prevent simultaneous same-name uploads overwriting bytes.
  return {
    filePath: `uploads/${user.urlId}/${randomUUID()}/${urlSafeName}`,
    urlPath: `/${user.urlId}/${urlSafeName}`,
    displayName: filename,
    urlSafeName,
  }
}

type UploadInput = {
  user: AuthenticatedUser
  storage: StorageProvider
  filePath: string
  urlPath: string
  displayName: string
  mimeType: string
  size: number
  /** The first `TYPE_CHECK_BYTES` stored; read back from storage when not given. */
  head?: Buffer
  /** Its location was already looked for on the way to storage. */
  locationRemoved?: boolean
  options: ResolvedUploadOptions
  passwordHash?: string | null
  isPaste?: boolean
  signal?: AbortSignal
  /** Publish in the caller's transaction; the caller enqueues processing after it commits. */
  transaction?: Prisma.TransactionClient
  /**
   * A caller's own last check, run in the publishing transaction after the
   * account, role and token have been read again. Throw to refuse the upload.
   */
  authorize?: (tx: Prisma.TransactionClient) => Promise<void>
}

/** What browsers and curl send for formats they have no type for (`.mkv`, `.7z`). */
const UNNAMED_TYPE = 'application/octet-stream'

const validatedUpload = Symbol('validated upload')
type PreparedUpload = UploadInput & {
  passwordHash: string | null
  [validatedUpload]: true
}

/** The start of a stored file, which shows what it is. */
export async function uploadHead(
  storage: StorageProvider,
  filePath: string,
  size: number,
  signal?: AbortSignal
): Promise<Buffer> {
  // S3 rejects a byte-range request for an empty object with HTTP 416.
  if (size === 0) return Buffer.alloc(0)
  const head = await storage.getFileStream(
    filePath,
    { start: 0, end: TYPE_CHECK_BYTES - 1 },
    signal
  )
  return (
    (await readBoundedStream(head, {
      idleMs: 30_000,
      maxBytes: TYPE_CHECK_BYTES,
      truncate: true,
      signal,
    })) ?? Buffer.alloc(0)
  )
}

/**
 * Takes the location out of an upload that was stored in parts, before the
 * transaction that publishes it: a long video in a bucket is copied for that.
 */
export async function removeUploadLocation(
  input: Pick<
    UploadInput,
    'user' | 'storage' | 'filePath' | 'mimeType' | 'size' | 'signal'
  >,
  head: Buffer
) {
  const { user, storage, filePath, mimeType, size, signal } = input
  if (mayHaveLocation(head))
    await removeStoredLocation(
      storage,
      { filePath, mimeType, size },
      () => removesLocation(user.id),
      signal
    )
}

/** Validate stored bytes before opening a transaction that publishes a batch. */
export async function prepareUpload(
  input: UploadInput
): Promise<PreparedUpload> {
  const { storage, filePath, mimeType, size, options } = input
  if (!Number.isSafeInteger(size) || size < 0)
    throw new UploadError('Invalid file size.')
  const sample =
    input.head ?? (await uploadHead(storage, filePath, size, input.signal))
  const normalizedClaim =
    mimeType.split(';', 1)[0]?.trim().toLowerCase() || UNNAMED_TYPE
  const type = await validateFileType(sample, normalizedClaim)
  // Browsers and curl name no type for formats they don't know (`.mkv`, `.7z`,
  // `.heic`): those get the type their bytes are.
  const adoptUnnamed =
    !type.valid && normalizedClaim === UNNAMED_TYPE && type.detectedType
  if (!type.valid && !adoptUnnamed)
    throw new UploadError(
      `${TYPE_MISMATCH}: detected ${type.detectedType}, claimed ${mimeType}`
    )
  const resolvedMimeType = adoptUnnamed || type.preferredType || mimeType
  // Whoever uploads in the browser sees it in the library next.
  if (input.user.credential === 'session') expectThumbnail(resolvedMimeType)
  if (!input.locationRemoved) await removeUploadLocation(input, sample)
  const passwordHash =
    input.passwordHash !== undefined
      ? input.passwordHash
      : await hashFilePassword(options.password)
  return {
    ...input,
    ...(resolvedMimeType !== mimeType && { mimeType: resolvedMimeType }),
    passwordHash,
    [validatedUpload]: true,
  }
}

/** How long publishing an upload may wait for a database connection. */
const PUBLISH_WAIT_MS = 10_000
/** How long it may take. Unpacking an archive can hold the account's row that long. */
const PUBLISH_LIMIT_MS = 120_000

/** When the last upload in line has had its turn to publish, by account. */
const publishing = new Map<string, Promise<unknown>>()

/**
 * Publishes one account's uploads one after another, as its row lock would.
 * Waiting here instead of in PostgreSQL holds no connection others need, and
 * takes nothing from the transaction's time.
 */
async function inTurn<T>(userId: string, publish: () => Promise<T>) {
  const before = publishing.get(userId) ?? Promise.resolve()
  const mine = before.then(publish)
  // Every publication ends within this time, unless the database never answers.
  // Then only the next in line goes ahead.
  const turn = before
    .then(() =>
      untilAborted(
        mine,
        AbortSignal.timeout(PUBLISH_WAIT_MS + PUBLISH_LIMIT_MS)
      )
    )
    .catch(() => {})
  publishing.set(userId, turn)
  try {
    return await mine
  } finally {
    if (publishing.get(userId) === turn) publishing.delete(userId)
  }
}

export async function publishPreparedUpload(input: PreparedUpload) {
  if (!input[validatedUpload]) throw new UploadError('Upload is not validated.')
  const { user, storage, filePath, displayName, mimeType, size, options } =
    input
  const storageTarget = storage.target
  const passwordHash = input.passwordHash
  const expiry = fileExpiry(options.expiresAt, options.expiryAction)
  const persist = async (tx: Prisma.TransactionClient) => {
    // Same order as settings/account policy updates: policy lock, then user lock.
    // Shared policy lock lets concurrent uploads proceed together while still
    // serializing against settings and role writes.
    await lockRoleChangesShared(tx)
    await lockUserRow(tx, user.id)
    const name = basename(input.urlPath)
    const fresh = await publishState(tx, user, name)
    if (!fresh) throw new UploadError('Account no longer exists.', 401)
    const { access, token } = fresh
    if (
      !hasPermission(access, 'files.upload') ||
      (input.isPaste && !hasPermission(access, 'pastes.create'))
    )
      throw new UploadError('Your role no longer allows this upload.', 403)
    if (options.folderId && !allows(access, 'fileIntoFolder'))
      throw new UploadError(
        'Your role cannot organize uploads into folders.',
        403
      )
    if (options.tagIds?.length && !hasPermission(access, 'tags.manage'))
      throw new UploadError('Your role cannot apply tags.', 403)
    if (expiry && !allows(access, EXPIRY_EFFECTS[expiry.action]))
      throw new UploadError(
        'Your role does not allow the selected expiration action. Disable expiration or ask for the required permission.',
        403
      )
    // Folder mutations take the same user lock, keeping this ownership check
    // and file publication atomic with folder removal.
    const folderId = await validateOwnedFolderId(
      user.id,
      options.folderId ?? null,
      tx
    )
    if (user.apiToken) {
      if (!token || !tokenUsable(token))
        throw new UploadError('Upload token has expired or been revoked.', 403)
      if (token.profileId && options.profileId !== token.profileId)
        throw new UploadError(
          'This token is restricted to its upload profile.',
          403
        )
      if (token.profileId)
        await findOwnedProfile(
          tx,
          user.id,
          token.profileId,
          () => new UploadError('The token upload profile was removed.', 403)
        )
    }
    await input.authorize?.(tx)
    assertFits(uploadCapacity(fresh.config, access, fresh.storageUsed), size)
    const sizeMB = bytesToMB(size)
    if (expiry && expiry.expiresAt <= new Date())
      throw new UploadError(
        'The selected expiration passed before upload finished.'
      )
    // An upload may have started before an administrator changed the URL ID.
    // Publish it under the locked user's current ID, keeping its object key stable.
    let urlPath = `/${fresh.urlId}/${name}`
    if (fresh.urlTaken) {
      const extension = extname(name)
      urlPath = `/${fresh.urlId}/${name.slice(0, name.length - extension.length)}-${randomUUID().slice(0, 12)}${extension}`
    }
    const {
      password: _password,
      folderId: _folderId,
      profileEffectiveRevision: _profileEffectiveRevision,
      ...persistedOptions
    } = options
    const file = await tx.file.create({
      data: {
        name: displayName,
        urlPath,
        path: filePath,
        storageTarget,
        mimeType,
        size: sizeMB,
        visibility: hasPermission(access, 'files.share')
          ? options.visibility
          : 'PRIVATE',
        isPaste: input.isPaste ?? false,
        password: passwordHash,
        userId: user.id,
        folderId,
        uploadOptions: {
          ...persistedOptions,
          ...storedExpiry(expiry),
        } as Prisma.InputJsonValue,
      },
    })
    await applyProfileTags(tx, file, options.tagIds ?? [])
    if (fresh.filenameRules) await applyAutomaticTags(file.id, 'filename', tx)
    await tx.user.update({
      where: { id: user.id },
      data: { storageUsed: { increment: sizeMB } },
    })
    if (expiry) await queueFileExpiration(tx, file, expiry)
    if (fresh.webhooks) await enqueueFileReady(tx, file)
    return file
  }
  // The file is already stored, so a busy moment is worth waiting out: with
  // the default two seconds, uploads that arrived together and found every
  // connection taken were answered 500 and their bytes thrown away.
  const file = input.transaction
    ? await persist(input.transaction)
    : await inTurn(user.id, () =>
        prisma.$transaction(persist, {
          maxWait: PUBLISH_WAIT_MS,
          timeout: PUBLISH_LIMIT_MS,
        })
      )
  setAuditTarget({ type: 'file', id: file.id, name: file.name })
  if (!input.transaction) enqueueUploadProcessing(file)
  return file
}

export async function finalizeUpload(input: UploadInput) {
  return publishPreparedUpload(await prepareUpload(input))
}

/** Call only after the transaction that publishes this file has committed. */
export function enqueueUploadProcessing(file: {
  id: string
  path: string
  mimeType: string
  name?: string
}) {
  // A video's frame is made now, while nobody waits for it, so the library
  // and link previews find it ready. It handles its own failures.
  const { kind } = fileKind(file)
  if (kind === 'video') void videoPoster(file)
  if (textReadable(file.mimeType)) {
    void ocrQueue
      .add({ filePath: file.path, fileId: file.id })
      .catch((error) => loggers.files.error('Background OCR failed', error))
  }
  // The search index worker picks it up; a file missed here is queued again
  // by indexing existing files from Settings.
  if (kind !== 'image' && kind !== 'video') return
  void queueUpload(file).catch((error) =>
    loggers.files.warn('Could not queue an upload for visual search', {
      fileId: file.id,
      error,
    })
  )
}

/** Never remove a committed object because response serialization or cleanup failed. */
export async function cleanupUncommittedUpload(
  storage: StorageProvider,
  filePath: string
) {
  if (!filePath) return
  try {
    if (
      await prisma.file.findFirst({
        where: { path: filePath },
        select: { id: true },
      })
    )
      return
    await storage.deleteFile(filePath)
  } catch (error) {
    loggers.files.warn('Could not clean up an uncommitted upload', {
      filePath,
      error,
    })
  }
}
