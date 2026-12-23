import { type File, Prisma } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { basename, extname } from 'node:path'

import { setAuditTarget } from '@/lib/audit'
import type { AuthenticatedUser } from '@/lib/auth/api-auth'
import { readConfig } from '@/lib/config'
import { lockRoleChangesShared, lockUserRow } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import {
  fileExpiry,
  queueFileExpiration,
  storedExpiry,
} from '@/lib/files/expiry'
import { fileKind } from '@/lib/files/file-kind'
import { urlSafeFilename } from '@/lib/files/filename'
import { typeFromName } from '@/lib/files/name-types'
import { hashFilePassword } from '@/lib/files/password-hash'
import { readBoundedStream } from '@/lib/files/stream-guard'
import { videoPoster } from '@/lib/files/video-poster'
import { validateOwnedFolderId } from '@/lib/folders/service'
import { tokenUsable } from '@/lib/integrations/tokens'
import { enqueueFileReady } from '@/lib/integrations/webhooks'
import { loggers } from '@/lib/logger'
import { ocrQueue } from '@/lib/ocr'
import { textReadable } from '@/lib/ocr/readable'
import { EXPIRY_EFFECTS, allows } from '@/lib/permissions/actions'
import {
  type PermissionSubject,
  hasPermission,
} from '@/lib/permissions/catalog'
import { getUserAccess } from '@/lib/permissions/server'
import { queueUpload } from '@/lib/search/visual/indexer'
import { validateFileType } from '@/lib/security/file-validation'
import type { StorageProvider } from '@/lib/storage'
import { isMissingObject } from '@/lib/storage/missing'
import { captureStorageTarget } from '@/lib/storage/targets'
import { applyAutomaticTags, applyProfileTags } from '@/lib/tags/service'
import { TYPE_MISMATCH } from '@/lib/uploads/refusals'
import { bytesToMB } from '@/lib/utils/size'

import { assertFits, uploadCapacity } from './capacity'
import { UploadError } from './options'
import { findOwnedProfile } from './profiles'
import type { ResolvedUploadOptions } from './schema'

export async function prepareUploadDestination(
  user: AuthenticatedUser,
  filename: string,
  options: ResolvedUploadOptions
) {
  const displayName = filename
  // A taken URL gets its suffix when the upload is published, under the lock.
  const urlSafeName = urlSafeFilename(filename, options.randomizeFileUrls)
  if (!urlSafeName || urlSafeName.includes('/') || urlSafeName.includes('\\'))
    throw new UploadError('Invalid filename.')
  setAuditTarget({ type: 'file', name: displayName })
  // Independent object keys prevent simultaneous same-name uploads overwriting bytes.
  return {
    filePath: `uploads/${user.urlId}/${randomUUID()}/${urlSafeName}`,
    urlPath: `/${user.urlId}/${urlSafeName}`,
    displayName,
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
  /**
   * The folder the file goes into, given the chosen one, asked after
   * `authorize` in the publishing transaction. So a folder it creates is
   * there only if the file is.
   */
  fileInto?: (
    tx: Prisma.TransactionClient,
    chosen: string | null
  ) => Promise<string | null>
  /**
   * A caller's own record of the new file, written with it in the publishing
   * transaction. Throw to publish nothing.
   */
  published?: (tx: Prisma.TransactionClient, file: File) => Promise<void>
  /**
   * An agent stores it through the MCP server. The file keeps that, and its
   * type comes from its name where neither its sender nor its bytes say it:
   * agents send files with curl, which names no type as a browser would.
   */
  byAgent?: boolean
  /**
   * Store the type the bytes are when the sender named none
   * (`application/octet-stream` or empty). Enabled by default so browsers and
   * CLI tools can upload formats without a registered OS MIME type (`.mkv`,
   * `.7z`, `.heic`, `.psd`, `.wasm`, etc.) while explicit cross-family claims
   * are still rejected.
   */
  adoptDetectedType?: boolean
}

/** What a sender that names no type sends. */
const UNNAMED_TYPE = 'application/octet-stream'

/**
 * How much of a file's start decides what type its bytes are. A caller that
 * names the type itself reads the same bytes, so the two always agree.
 */
export const TYPE_CHECK_BYTES = 4100

const validatedUpload = Symbol('validated upload')
type PreparedUpload = UploadInput & {
  passwordHash: string | null
  [validatedUpload]: true
}

/** Validate stored bytes before opening a transaction that publishes a batch. */
export async function prepareUpload(
  input: UploadInput
): Promise<PreparedUpload> {
  const { storage, filePath, mimeType, size, options } = input
  if (!Number.isSafeInteger(size) || size < 0)
    throw new UploadError('Invalid file size.')
  let sample: Buffer = Buffer.alloc(0)
  // S3 rejects a byte-range request for an empty object with HTTP 416.
  if (size > 0) {
    const head = await storage.getFileStream(
      filePath,
      { start: 0, end: TYPE_CHECK_BYTES - 1 },
      input.signal
    )
    sample =
      (await readBoundedStream(head, {
        idleMs: 30_000,
        maxBytes: TYPE_CHECK_BYTES,
        truncate: true,
        signal: input.signal,
      })) ?? Buffer.alloc(0)
  }
  const normalizedClaim =
    mimeType.split(';', 1)[0]?.trim().toLowerCase() || UNNAMED_TYPE
  const type = await validateFileType(sample, normalizedClaim)
  const adoptUnnamed =
    !type.valid &&
    input.adoptDetectedType !== false &&
    normalizedClaim === UNNAMED_TYPE &&
    type.detectedType
  if (!type.valid && !adoptUnnamed)
    throw new UploadError(
      `${TYPE_MISMATCH}: detected ${type.detectedType}, claimed ${mimeType}`
    )
  const namedType =
    input.byAgent && normalizedClaim === UNNAMED_TYPE
      ? typeFromName(input.displayName, type.detectedType)
      : undefined
  const resolvedMimeType =
    namedType || adoptUnnamed || type.preferredType || mimeType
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

/**
 * Refuses an upload with options the role does not allow. Publishing asks
 * this under the role lock; whoever fixes the options before the bytes are
 * sent can ask it then as well, so nobody sends a file for nothing.
 */
export function assertRoleAllows(
  access: PermissionSubject,
  options: Pick<
    ResolvedUploadOptions,
    'folderId' | 'tagIds' | 'expiresAt' | 'expiryAction'
  >,
  isPaste = false
) {
  const expiry = fileExpiry(options.expiresAt, options.expiryAction)
  if (
    !hasPermission(access, 'files.upload') ||
    (isPaste && !hasPermission(access, 'pastes.create'))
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
}

/** How long publishing an upload may wait for a database connection. */
const PUBLISH_WAIT_MS = 10_000

export async function publishPreparedUpload(input: PreparedUpload) {
  if (!input[validatedUpload]) throw new UploadError('Upload is not validated.')
  const { user, storage, filePath, displayName, mimeType, size, options } =
    input
  const storageTarget = captureStorageTarget(storage)
  const passwordHash = input.passwordHash
  const expiry = fileExpiry(options.expiresAt, options.expiryAction)
  const persist = async (tx: Prisma.TransactionClient) => {
    // Same order as settings/account policy updates: policy lock, then user lock.
    // Shared policy lock lets concurrent uploads proceed together while still
    // serializing against settings and role writes.
    await lockRoleChangesShared(tx)
    const config = await readConfig(tx)
    await lockUserRow(tx, user.id)
    const fresh = await tx.user.findUnique({ where: { id: user.id } })
    if (!fresh) throw new UploadError('Account no longer exists.', 401)
    const access = await getUserAccess(user.id, tx)
    assertRoleAllows(access, options, input.isPaste)
    const existing = await tx.file.findFirst({
      where: { userId: user.id, path: filePath },
    })
    if (existing) return { file: existing, created: false }
    // Folder mutations take the same user lock, keeping this ownership check
    // and file publication atomic with folder removal.
    const chosen = await validateOwnedFolderId(
      user.id,
      options.folderId ?? null,
      tx
    )
    if (user.apiToken) {
      // The token's row is held to the commit, so revoking it either
      // finished before this read, and is seen by it, or waits until the
      // file is published. Reading alone would let a revocation commit in
      // between, and the file after it.
      await tx.$queryRaw`SELECT "id" FROM "ApiToken" WHERE "id" = ${user.apiToken.id} FOR SHARE`
      const token = await tx.apiToken.findUnique({
        where: { id: user.apiToken.id },
      })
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
    const folderId = input.fileInto ? await input.fileInto(tx, chosen) : chosen
    assertFits(uploadCapacity(config, access, fresh.storageUsed), size)
    const sizeMB = bytesToMB(size)
    if (expiry && expiry.expiresAt <= new Date())
      throw new UploadError(
        'The selected expiration passed before upload finished.'
      )
    // An upload may have started before an administrator changed the URL ID.
    // Publish it under the locked user's current ID, keeping its object key stable.
    const name = basename(input.urlPath)
    let urlPath = `/${fresh.urlId}/${name}`
    if (await tx.file.findUnique({ where: { urlPath } })) {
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
        uploadedByAgent: input.byAgent ?? false,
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
    await applyAutomaticTags(file.id, 'filename', tx)
    await tx.user.update({
      where: { id: user.id },
      data: { storageUsed: { increment: sizeMB } },
    })
    if (expiry) await queueFileExpiration(tx, file, expiry)
    await enqueueFileReady(tx, file)
    await input.published?.(tx, file)
    return { file, created: true }
  }
  // The file is already stored, so a busy moment is worth waiting out: with
  // the default two seconds, uploads that arrived together and found every
  // connection taken were answered 500 and their bytes thrown away.
  const result = input.transaction
    ? await persist(input.transaction)
    : await prisma.$transaction(persist, { maxWait: PUBLISH_WAIT_MS })
  setAuditTarget({ type: 'file', id: result.file.id, name: result.file.name })
  if (result.created && !input.transaction) enqueueUploadProcessing(result.file)
  return result.file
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
      .catch((error) =>
        loggers.files.error('Background OCR failed', error as Error)
      )
  }
  // The search index worker picks it up; a file missed here is queued again
  // by indexing existing files from Settings.
  if (kind !== 'image' && kind !== 'video') return
  void queueUpload(file).catch((error) =>
    loggers.files.warn('Could not queue an upload for visual search', {
      fileId: file.id,
      error: error instanceof Error ? error.message : String(error),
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
    // Nothing had arrived there yet.
    if (isMissingObject(error)) return
    loggers.files.warn('Could not clean up an uncommitted upload', {
      filePath,
      error,
    })
  }
}
