import { Prisma } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { basename, extname } from 'node:path'

import { setAuditTarget } from '@/lib/audit'
import type { AuthenticatedUser } from '@/lib/auth/api-auth'
import { readConfig } from '@/lib/config'
import { lockRoleChanges, lockUserRow } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import {
  fileExpiry,
  queueFileExpiration,
  storedExpiry,
} from '@/lib/files/expiry'
import { fileKind } from '@/lib/files/file-kind'
import { urlSafeFilename } from '@/lib/files/filename'
import { hashFilePassword } from '@/lib/files/password-hash'
import { videoPoster } from '@/lib/files/video-poster'
import { validateOwnedFolderId } from '@/lib/folders/service'
import { tokenUsable } from '@/lib/integrations/tokens'
import { enqueueFileReady } from '@/lib/integrations/webhooks'
import { loggers } from '@/lib/logger'
import { ocrQueue } from '@/lib/ocr'
import { textReadable } from '@/lib/ocr/readable'
import { EXPIRY_EFFECTS, allows } from '@/lib/permissions/actions'
import { hasPermission } from '@/lib/permissions/catalog'
import { getUserAccess } from '@/lib/permissions/server'
import { enqueuePluginRuns } from '@/lib/plugins/background'
import {
  type CheckBudget,
  UploadRefused,
  type UploadVerdict,
  checkUpload,
  finishUploadChecks,
  resolveUploadChanges,
} from '@/lib/plugins/uploads'
import { queueUpload } from '@/lib/search/visual/indexer'
import { validateFileType } from '@/lib/security/file-validation'
import type { StorageProvider } from '@/lib/storage'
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
   * Store the type the bytes are when the sender named none. Tools such as
   * curl send `application/octet-stream` for most formats, which would
   * otherwise be refused as a mismatch. The bytes decide; a claimed type is
   * still checked against them.
   */
  adoptDetectedType?: boolean
  /**
   * The person who made the link or command chose the options, and nobody
   * holding it can change them: plugins may only tag, rename or refuse.
   * Uploads with a token bound to an upload profile are fixed too.
   */
  fixed?: boolean
  /** A file extracted from an archive, which keeps the archive's folders. */
  archiveMember?: boolean
  /** An archive's time left for plugin checks, which every member's checks draw on. */
  checkBudget?: CheckBudget
  /**
   * Plugin checks already run, before a lock the caller holds was taken.
   * Without them, they run here.
   */
  plugins?: UploadVerdict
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
  plugins: UploadVerdict
  [validatedUpload]: true
}

/** Validate stored bytes before opening a transaction that publishes a batch. */
export async function prepareUpload(
  input: UploadInput
): Promise<PreparedUpload> {
  const { storage, filePath, mimeType, size, options } = input
  if (!Number.isSafeInteger(size) || size < 0)
    throw new UploadError('Invalid file size.')
  const chunks: Buffer[] = []
  // S3 rejects a byte-range request for an empty object with HTTP 416.
  if (size > 0) {
    const head = await storage.getFileStream(
      filePath,
      { start: 0, end: TYPE_CHECK_BYTES - 1 },
      input.signal
    )
    for await (const chunk of head) chunks.push(Buffer.from(chunk))
  }
  const type = await validateFileType(Buffer.concat(chunks), mimeType)
  const adopted =
    !type.valid &&
    input.adoptDetectedType &&
    mimeType === UNNAMED_TYPE &&
    type.detectedType
  if (!type.valid && !adopted)
    throw new UploadError(
      `${TYPE_MISMATCH}: detected ${type.detectedType}, claimed ${mimeType}`
    )
  const passwordHash =
    input.passwordHash !== undefined
      ? input.passwordHash
      : await hashFilePassword(options.password)
  // Plugins see the upload once its type is known, before anything is
  // published, and hold no lock while they run.
  const plugins =
    input.plugins ??
    (await checkUpload({
      userId: input.user.id,
      name: input.displayName,
      type: adopted || mimeType,
      size,
      options,
      hasPassword: Boolean(passwordHash),
      budget: input.checkBudget,
    }))
  if (plugins.refusal !== undefined) throw new UploadRefused(plugins.refusal)
  return {
    ...input,
    ...(adopted && { mimeType: adopted }),
    passwordHash,
    plugins,
    [validatedUpload]: true,
  }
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
    await lockRoleChanges(tx)
    const config = await readConfig(tx)
    await lockUserRow(tx, user.id)
    const fresh = await tx.user.findUnique({ where: { id: user.id } })
    if (!fresh) throw new UploadError('Account no longer exists.', 401)
    const access = await getUserAccess(user.id, tx)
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
    const existing = await tx.file.findFirst({
      where: { userId: user.id, path: filePath },
    })
    if (existing) return { file: existing, created: false }
    // Folder mutations take the same user lock, keeping this ownership check
    // and file publication atomic with folder removal.
    const folderId = await validateOwnedFolderId(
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
    assertFits(uploadCapacity(config, access, fresh.storageUsed), size)
    const sizeMB = bytesToMB(size)
    if (expiry && expiry.expiresAt <= new Date())
      throw new UploadError(
        'The selected expiration passed before upload finished.'
      )
    // What plugin checks returned, with the uploader's permissions as they
    // are now. A change the uploader couldn't make is dropped, never a 403.
    const plugged = await resolveUploadChanges(tx, input.plugins, {
      userId: user.id,
      access,
      fixed: input.fixed === true || Boolean(user.apiToken?.profileId),
      archiveMember: input.archiveMember === true,
      hasExpiry: Boolean(expiry),
    })
    const publishedExpiry = expiry ?? plugged.expiry ?? null
    // An upload may have started before an administrator changed the URL ID.
    // Publish it under the locked user's current ID, keeping its object key stable.
    // A plugin's new name makes a name-based link follow it; a random link
    // stays random.
    const renamed =
      plugged.name && !options.randomizeFileUrls
        ? urlSafeFilename(plugged.name)
        : ''
    const name =
      renamed && !/[\\/]/.test(renamed) ? renamed : basename(input.urlPath)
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
        name: plugged.name ?? displayName,
        urlPath,
        path: filePath,
        storageTarget,
        mimeType,
        size: sizeMB,
        visibility:
          plugged.visibility ??
          (hasPermission(access, 'files.share')
            ? options.visibility
            : 'PRIVATE'),
        isPaste: input.isPaste ?? false,
        password: passwordHash,
        userId: user.id,
        folderId: plugged.folderId ?? folderId,
        uploadOptions: {
          ...persistedOptions,
          ...storedExpiry(publishedExpiry),
        } as Prisma.InputJsonValue,
      },
    })
    await applyProfileTags(tx, file, options.tagIds ?? [])
    await finishUploadChecks(tx, input.plugins, plugged, file)
    await applyAutomaticTags(file.id, 'filename', tx)
    await tx.user.update({
      where: { id: user.id },
      data: { storageUsed: { increment: sizeMB } },
    })
    if (publishedExpiry) await queueFileExpiration(tx, file, publishedExpiry)
    await enqueueFileReady(tx, file)
    await enqueuePluginRuns(tx, file)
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
    loggers.files.warn('Could not clean up an uncommitted upload', {
      filePath,
      error,
    })
  }
}
