import { type Prisma } from '@prisma/client'
import { fileTypeFromBuffer } from 'file-type'
import { createReadStream } from 'node:fs'
import { open, stat } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { pipeline } from 'node:stream'
import type { z } from 'zod'

import { recordAudit, setAuditOutcome, setAuditTarget } from '@/lib/audit'
import { readConfig } from '@/lib/config'
import { lockRoleChanges, lockUserRow } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { getEmailConfig } from '@/lib/email/config'
import { requiresEmailVerification } from '@/lib/email/policy'
import { fileKind, isTextKind } from '@/lib/files/file-kind'
import { insertFolder, validateOwnedFolderId } from '@/lib/folders/service'
import { loggers } from '@/lib/logger'
import { actionPermissions, allows } from '@/lib/permissions/actions'
import { type Permission, hasPermission } from '@/lib/permissions/catalog'
import {
  PermissionError,
  getUserAccess,
  requireActorPermission,
} from '@/lib/permissions/server'
import { type StorageProvider, getStorageProvider } from '@/lib/storage'
import { queueStorageDeletion } from '@/lib/storage/deletion'
import { assertFits, uploadCapacity } from '@/lib/uploads/capacity'
import {
  accountUploadOptions,
  effectiveUploadRevision,
} from '@/lib/uploads/effective-settings'
import {
  enqueueUploadProcessing,
  prepareUpload,
  prepareUploadDestination,
  publishPreparedUpload,
} from '@/lib/uploads/finalize'
import { removesLocation } from '@/lib/uploads/location/preference'
import { LocationFilter } from '@/lib/uploads/location/remove'
import { resolveUploadOptions, tokenFixesUploads } from '@/lib/uploads/options'
import { ProfileNotFoundError, findOwnedProfile } from '@/lib/uploads/profiles'
import {
  type ResolvedUploadOptions,
  mergeUploadOptions,
  uploadProfileOptionsSchema,
} from '@/lib/uploads/schema'
import { mbToBytes } from '@/lib/utils/size'

import type { IndexedEntry } from './archive-index'
import {
  archiveEntry,
  archiveFormat,
  archiveListing,
  archiveSourceRef,
  sourceStorage,
} from './browse'
import { createArchive, readArchive } from './codec'
import { ArchiveError } from './errors'
import type {
  ArchiveActor,
  createArchiveSchema,
  extractArchiveSchema,
} from './http'
import type { ArchiveEntrySelector } from './index-cache'
import type { ArchiveOperation } from './operation'
import { ARCHIVE_LIMITS, type ArchiveManifest } from './shared'
import { type SharedArchiveAccess, confirmSharedArchive } from './sharing'
import { type SourceFile, sameArchiveSource, sourceSelect } from './source'

type Prepared = Awaited<ReturnType<typeof prepareUpload>>

async function ownedFiles(actor: ArchiveActor, ids: string[]) {
  const files = await prisma.file.findMany({
    where: { id: { in: ids }, userId: actor.user.id },
    select: sourceSelect,
  })
  if (files.length !== ids.length) {
    setAuditOutcome('denied')
    throw new ArchiveError(
      'One or more source files are unavailable.',
      404,
      true
    )
  }
  return ids.map((id) => files.find((file) => file.id === id)!)
}

/** Keep source read evidence separate from the output archive being created. */
async function stageArchiveSource(
  file: SourceFile,
  operation: ArchiveOperation,
  maxBytes: number
) {
  const event = {
    action: 'archive.source.read',
    category: 'archives',
    targetType: 'file',
    targetId: file.id,
    targetName: file.name,
  }
  try {
    const source = await operation.stage(
      await sourceStorage(file),
      file.path,
      maxBytes
    )
    // A provider can end the stream cleanly after returning only part of
    // the file. Never publish those bytes as a complete member.
    if (source.size !== Math.round(mbToBytes(file.size))) throw sourceChanged()
    await recordAudit({ ...event, details: { size: source.size } })
    return source
  } catch (error) {
    await recordAudit({
      ...event,
      outcome: 'failure',
      details: { reason: 'Archive source could not be read' },
    })
    throw error
  }
}

async function ownedFile(actor: ArchiveActor, id: string) {
  const [file] = await ownedFiles(actor, [id])
  setAuditTarget({ type: 'file', id: file.id, name: file.name })
  return file
}

type ListingOptions = {
  gzip?: boolean
  progress: boolean
  after: number
  limit?: number
  signal: AbortSignal
}

function memberReadAudit(source: SourceFile) {
  return (entry: IndexedEntry, length: number) =>
    recordAudit({
      action: 'archive.member.read',
      category: 'archives',
      targetType: 'file',
      targetId: source.id,
      targetName: source.name,
      details: { name: entry.path, size: entry.size, bytes: length },
    })
}

/** Owner library listing; reads only the archive index, never every member. */
export async function listArchive(
  actor: ArchiveActor,
  id: string,
  options: ListingOptions
) {
  const file = await ownedFile(actor, id)
  return archiveListing(await archiveSourceRef(file), {
    ...options,
    requester: `user:${actor.user.id}`,
    confirm: () => confirmRead(actor, file, options.signal),
  })
}

export async function readArchiveEntry(
  actor: ArchiveActor,
  id: string,
  selector: ArchiveEntrySelector,
  request: Request,
  inline: boolean
) {
  const file = await ownedFile(actor, id)
  return archiveEntry(await archiveSourceRef(file), selector, {
    request,
    requester: `user:${actor.user.id}`,
    inline,
    confirm: () => confirmRead(actor, file, request.signal),
    audit: memberReadAudit(file),
  })
}

export async function listSharedArchive(
  access: SharedArchiveAccess,
  options: ListingOptions & { requester: string }
) {
  return archiveListing(await archiveSourceRef(access.file), {
    ...options,
    confirm: () => confirmSharedArchive(access, options.signal),
  })
}

export async function readSharedArchiveEntry(
  access: SharedArchiveAccess,
  selector: ArchiveEntrySelector,
  request: Request,
  options: { inline: boolean; requester: string }
) {
  return archiveEntry(await archiveSourceRef(access.file), selector, {
    request,
    requester: options.requester,
    inline: options.inline,
    confirm: () => confirmSharedArchive(access, request.signal),
    audit: memberReadAudit(access.file),
  })
}

const profileChanged = () =>
  new ArchiveError(
    'The selected upload profile changed or was removed. Refresh and try again.',
    409
  )
const settingsChanged = () =>
  new ArchiveError(
    'The selected profile’s effective settings changed. Review the refreshed settings and try again.',
    409
  )
const sourceChanged = () =>
  new ArchiveError(
    'A source file changed or was removed. Refresh and try again.',
    409
  )

async function lockPublication(
  tx: Prisma.TransactionClient,
  actor: ArchiveActor,
  sources: SourceFile[],
  permissions: Permission[],
  options: ResolvedUploadOptions
) {
  await lockRoleChanges(tx)
  await lockUserRow(tx, actor.user.id)
  const access = await requireActorPermission(tx, actor.user.id, permissions[0])
  if (permissions.some((permission) => !hasPermission(access, permission)))
    throw new ArchiveError(
      'Your role no longer allows this archive operation.',
      403
    )
  const user = await tx.user.findUnique({
    where: { id: actor.user.id },
    select: {
      sessionVersion: true,
      randomizeFileUrls: true,
      defaultFileExpiration: true,
      defaultFileExpirationAction: true,
    },
  })
  if (!user || user.sessionVersion !== actor.sessionVersion)
    throw new ArchiveError('Sign in again to continue.', 401)
  // Whatever row this takes comes after the role lock and the account's row,
  // the order uploads take a credential's row in.
  await actor.authorize?.(tx)
  if (options.profileId) {
    const profile = await findOwnedProfile(
      tx,
      actor.user.id,
      options.profileId,
      profileChanged
    )
    if (profile.updatedAt.toISOString() !== options.profileRevision)
      throw profileChanged()
    const config = await readConfig(tx)
    const revision = effectiveUploadRevision(
      actor.user.id,
      profile.id,
      accountUploadOptions(user, config),
      uploadProfileOptionsSchema.parse(profile.options),
      hasPermission(access, 'files.share')
    )
    if (revision !== options.profileEffectiveRevision) throw settingsChanged()
  }
  const current = await tx.file.findMany({
    where: {
      userId: actor.user.id,
      id: { in: sources.map((file) => file.id) },
    },
    select: sourceSelect,
  })
  const byId = new Map(current.map((file) => [file.id, file]))
  if (
    sources.some((file) => {
      const fresh = byId.get(file.id)
      return !fresh || !sameArchiveSource(fresh, file)
    })
  )
    throw sourceChanged()
}

/** Confirm owner access again when serving a read took noticeable time. */
async function confirmRead(
  actor: ArchiveActor,
  file: SourceFile,
  signal: AbortSignal
) {
  signal.throwIfAborted()
  const [user, email, access, current] = await Promise.all([
    prisma.user.findUnique({ where: { id: actor.user.id } }),
    getEmailConfig(),
    getUserAccess(actor.user.id),
    prisma.file.findFirst({
      where: { id: file.id, userId: actor.user.id },
      select: sourceSelect,
    }),
  ])
  if (!user || requiresEmailVerification(user, email))
    throw new PermissionError('Your account no longer has access')
  if (!allows(access, 'viewFiles'))
    throw new PermissionError('You no longer have permission for this action')
  if (user.sessionVersion !== actor.sessionVersion)
    throw new ArchiveError('Sign in again to continue.', 401)
  if (!current || !sameArchiveSource(current, file)) throw sourceChanged()
  if (actor.authorize)
    await prisma.$transaction(actor.authorize, {
      timeout: 10_000,
      maxWait: 10_000,
    })
  signal.throwIfAborted()
}

/** Early resource check; locked finalization still enforces current limits atomically. */
async function preflightCapacity(actor: ArchiveActor, sizes: number[]) {
  const [config, user] = await Promise.all([
    readConfig(prisma),
    prisma.user.findUnique({
      where: { id: actor.user.id },
      select: { storageUsed: true },
    }),
  ])
  if (!user) throw new ArchiveError('Account no longer exists.', 401)
  assertFits(uploadCapacity(config, actor.user, user.storageUsed), sizes)
}

/**
 * What the results are published with, and where: the named profile's
 * settings, else private and unexpiring, in the folder the request names.
 * A token that fixes its uploads publishes with what it fixes, as its
 * uploads do: asked for no folder, the results go where its settings put
 * uploads, and another folder or profile is refused.
 */
async function archiveOptions(
  actor: ArchiveActor,
  input: {
    folderId: string | null
    profileId?: string | null
    profileRevision?: string
    profileEffectiveRevision?: string
  }
) {
  await validateOwnedFolderId(actor.user.id, input.folderId)
  const fixes = Boolean(
    actor.user.apiToken && tokenFixesUploads(actor.user.apiToken)
  )
  let options: ResolvedUploadOptions
  try {
    options =
      input.profileId || fixes
        ? await resolveUploadOptions(actor.user, {
            ...(input.profileId && { profileId: input.profileId }),
            ...((input.folderId || !fixes) && { folderId: input.folderId }),
          })
        : mergeUploadOptions(
            {},
            {},
            {
              profileId: null,
              folderId: input.folderId,
              visibility: 'PRIVATE',
              password: null,
              expiration: 'DISABLED',
              expiresAt: null,
              tagIds: [],
            }
          )
  } catch (error) {
    if (
      (input.profileRevision || input.profileEffectiveRevision) &&
      error instanceof ProfileNotFoundError
    )
      throw profileChanged()
    throw error
  }
  if (
    input.profileRevision &&
    options.profileRevision !== new Date(input.profileRevision).toISOString()
  )
    throw profileChanged()
  if (
    input.profileEffectiveRevision &&
    options.profileEffectiveRevision !== input.profileEffectiveRevision
  )
    throw settingsChanged()
  return options
}

const TEXT_TYPES: Record<string, string> = {
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.xml': 'application/xml',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
}

/** The start of a staged file, as much as `prepareUpload` reads back. */
async function readHead(diskPath: string) {
  const file = await open(diskPath, 'r')
  try {
    const buffer = Buffer.alloc(4100)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
    return buffer.subarray(0, bytesRead)
  } finally {
    await file.close()
  }
}

async function sniffType(head: Buffer, name: string) {
  const detected = await fileTypeFromBuffer(head)
  if (detected) return detected.mime
  return (
    TEXT_TYPES[extname(name).toLowerCase()] ??
    (isTextKind(fileKind({ name, mimeType: '' }).kind)
      ? 'text/plain'
      : 'application/octet-stream')
  )
}

type UploadOutput = (
  diskPath: string,
  name: string,
  expectedSize: number,
  mimeType?: string
) => Promise<Prepared>

async function publishArchive<Staged, Result>(
  {
    actor,
    operation,
    options,
    sources,
    permissions,
  }: {
    actor: ArchiveActor
    operation: ArchiveOperation
    options: ResolvedUploadOptions
    sources: SourceFile[]
    permissions: Permission[]
  },
  steps: {
    stage: (upload: UploadOutput) => Promise<Staged>
    commit: (tx: Prisma.TransactionClient, staged: Staged) => Promise<Result>
  }
): Promise<Result> {
  const storage = await getStorageProvider()
  const written: string[] = []
  const upload: UploadOutput = async (
    diskPath,
    name,
    expectedSize,
    mimeType
  ) => {
    operation.signal.throwIfAborted()
    const destination = await prepareUploadDestination(
      actor.user,
      name,
      options
    )
    const head = await readHead(diskPath)
    const type = mimeType ?? (await sniffType(head, name))
    written.push(destination.filePath)
    const filter = new LocationFilter(() => removesLocation(actor.user.id))
    pipeline(
      createReadStream(diskPath, { signal: operation.signal }),
      filter,
      () => {}
    )
    const { size } = await storage.uploadStream(
      filter,
      destination.filePath,
      type,
      operation.signal
    )
    if (size !== expectedSize)
      throw new ArchiveError(
        'The generated file size changed during upload.',
        409
      )
    return prepareUpload({
      user: actor.user,
      storage,
      ...destination,
      mimeType: type,
      size,
      head,
      locationRemoved: filter.complete,
      options,
      passwordHash: null,
      signal: operation.signal,
    })
  }
  try {
    const staged = await steps.stage(upload)
    operation.signal.throwIfAborted()
    const timeout = operation.transactionTimeout()
    return await prisma.$transaction(
      async (tx) => {
        await lockPublication(tx, actor, sources, permissions, options)
        operation.signal.throwIfAborted()
        const result = await steps.commit(tx, staged)
        operation.signal.throwIfAborted()
        return result
      },
      { timeout, maxWait: Math.min(10_000, timeout) }
    )
  } catch (error) {
    await cleanupWritten(actor, storage, written)
    throw error
  }
}

async function cleanupWritten(
  actor: ArchiveActor,
  storage: StorageProvider,
  paths: string[]
) {
  if (!paths.length) return
  try {
    await prisma.$transaction(
      async (tx) => {
        const committed = new Set(
          (
            await tx.file.findMany({
              where: { path: { in: paths } },
              select: { path: true },
            })
          ).map((file) => file.path)
        )
        for (const path of paths)
          if (!committed.has(path))
            await queueStorageDeletion(tx, actor.user.id, path, storage.target)
      },
      { timeout: 60_000 }
    )
  } catch (error) {
    loggers.files.error(
      'Could not queue uncommitted archive objects for cleanup',
      error,
      { paths }
    )
  }
}

function plannedDirectories(manifest: ArchiveManifest) {
  const paths = new Set<string>()
  for (const entry of manifest.entries) {
    const parts = entry.path.split('/')
    const count = entry.type === 'directory' ? parts.length : parts.length - 1
    for (let i = 1; i <= count; i++) paths.add(parts.slice(0, i).join('/'))
  }
  return [...paths].sort(
    (a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b)
  )
}

export async function extractArchive(
  actor: ArchiveActor,
  id: string,
  input: z.infer<typeof extractArchiveSchema>,
  operation: ArchiveOperation
) {
  const options = await archiveOptions(actor, input)
  const parentId = options.folderId ?? null
  const source = await ownedFile(actor, id)
  const stagedSource = await stageArchiveSource(
    source,
    operation,
    ARCHIVE_LIMITS.archiveBytes
  )
  const manifest = await readArchive(
    stagedSource.diskPath,
    archiveFormat(source).name,
    { signal: operation.signal, directory: operation.directory }
  )
  const directories = plannedDirectories(manifest)
  const fileEntries = manifest.entries.filter((entry) => entry.type === 'file')
  await preflightCapacity(
    actor,
    fileEntries.map((entry) => entry.size)
  )
  try {
    const result = await publishArchive(
      {
        actor,
        operation,
        options,
        sources: [source],
        permissions: actionPermissions('extractArchive'),
      },
      {
        stage: async (upload) => {
          const prepared = new Map<string, Prepared>()
          for (const entry of fileEntries) {
            if (!entry.diskPath)
              throw new ArchiveError('Archive entry was not staged.', 500)
            prepared.set(
              entry.path,
              await upload(entry.diskPath, basename(entry.path), entry.size)
            )
          }
          return prepared
        },
        commit: async (tx, prepared) => {
          await validateOwnedFolderId(actor.user.id, parentId, tx)
          const wrapper = await insertFolder(
            tx,
            actor.user.id,
            { name: input.name, parentId },
            { id: true }
          )
          const folderIds = new Map([['', wrapper.id]])
          for (const path of directories) {
            operation.signal.throwIfAborted()
            const slash = path.lastIndexOf('/')
            const folder = await insertFolder(
              tx,
              actor.user.id,
              {
                name: path.slice(slash + 1),
                parentId: folderIds.get(
                  slash === -1 ? '' : path.slice(0, slash)
                )!,
              },
              { id: true }
            )
            folderIds.set(path, folder.id)
          }
          const files = []
          for (const [path, upload] of prepared) {
            operation.signal.throwIfAborted()
            const slash = path.lastIndexOf('/')
            const file = await publishPreparedUpload({
              ...upload,
              options: {
                ...upload.options,
                folderId: folderIds.get(
                  slash === -1 ? '' : path.slice(0, slash)
                )!,
              },
              transaction: tx,
            })
            files.push(file)
            await recordAudit({
              action: 'archive.member.extract',
              category: 'archives',
              targetType: 'file',
              targetId: file.id,
              targetName: file.name,
              details: {
                fileId: source.id,
                name: path,
                folderId: file.folderId,
              },
            })
          }
          return { wrapper, files }
        },
      }
    )
    for (const file of result.files) enqueueUploadProcessing(file)
    return {
      folderId: result.wrapper.id,
      fileCount: manifest.fileCount,
      totalBytes: manifest.totalBytes,
    }
  } finally {
    setAuditTarget({ type: 'file', id: source.id, name: source.name })
  }
}

function memberNames(files: SourceFile[]) {
  const used = new Set<string>()
  return files.map((file) => {
    let name = basename(file.name.normalize('NFKC').replace(/\\/g, '/'))
      .replace(/[\p{Cc}\p{Cf}\uFFFD]/gu, '')
      .replace(/:/g, '-')
      .trim()
    if (!name || name === '.' || name === '..') name = 'file'
    name = Array.from(name).slice(0, 180).join('')
    while (name.length > 180) name = Array.from(name).slice(0, -1).join('')
    const extension = extname(name)
    const stem = name.slice(0, name.length - extension.length)
    let candidate = name
    for (let index = 2; used.has(candidate.toLowerCase()); index++)
      candidate = `${stem} (${index})${extension}`
    used.add(candidate.toLowerCase())
    return candidate
  })
}

export async function createAccountArchive(
  actor: ArchiveActor,
  input: z.infer<typeof createArchiveSchema>,
  operation: ArchiveOperation
) {
  const suffix = input.format === 'zip' ? '.zip' : '.tar.gz'
  const name = input.name.toLowerCase().endsWith(suffix)
    ? input.name
    : input.name + suffix
  setAuditTarget({ type: 'file', name })
  if (input.folderId && !allows(actor.user, 'fileIntoFolder'))
    throw new ArchiveError('Your role cannot save archives into folders.', 403)
  const options = await archiveOptions(actor, input)
  const folderId = options.folderId ?? null
  // Sources are read only once the folder and profile are accepted, keeping
  // refusals in order.
  const sources = await ownedFiles(actor, input.fileIds)
  const names = memberNames(sources)
  const entries = []
  let totalBytes = 0
  for (const [index, file] of sources.entries()) {
    const staged = await stageArchiveSource(
      file,
      operation,
      Math.min(
        ARCHIVE_LIMITS.fileBytes,
        ARCHIVE_LIMITS.expandedBytes - totalBytes
      )
    )
    totalBytes += staged.size
    entries.push({
      path: names[index],
      localPath: staged.diskPath,
      size: staged.size,
    })
  }
  const outputPath = operation.path()
  await createArchive(outputPath, input.format, entries, operation.signal)
  const outputSize = (await stat(outputPath)).size
  await preflightCapacity(actor, [outputSize])
  const file = await publishArchive(
    {
      actor,
      operation,
      options,
      sources,
      permissions: actionPermissions(
        folderId ? ['createArchive', 'fileIntoFolder'] : 'createArchive'
      ),
    },
    {
      stage: (upload) =>
        upload(
          outputPath,
          name,
          outputSize,
          input.format === 'zip' ? 'application/zip' : 'application/gzip'
        ),
      commit: (tx, prepared) =>
        publishPreparedUpload({
          ...prepared,
          options: { ...prepared.options, folderId },
          transaction: tx,
        }),
    }
  )
  enqueueUploadProcessing(file)
  setAuditTarget({ type: 'file', id: file.id, name: file.name })
  return {
    file: {
      id: file.id,
      name: file.name,
      urlPath: file.urlPath,
      folderId: file.folderId,
    },
    totalBytes: outputSize,
  }
}
