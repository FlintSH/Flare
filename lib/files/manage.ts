import type { FileVisibility, Prisma } from '@prisma/client'
import { z } from 'zod'

import { recordAudit, setAuditTarget } from '@/lib/audit'
import { escapeLike } from '@/lib/database/like'
import { lockUserRow } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { readSnapshot } from '@/lib/database/read-snapshot'
import { HttpError } from '@/lib/http/errors'
import { pageWindow } from '@/lib/http/pagination'
import { prismaAnswers } from '@/lib/http/prisma'
import { deleteAssociatedFiles } from '@/lib/library/delete-files'
import { loggers } from '@/lib/logger'
import { wakeIntervalWorker } from '@/lib/runtime/interval-worker'
import { getStorageProvider } from '@/lib/storage'
import { STORAGE_DELETION_RETRY_MS } from '@/lib/storage/deletion'
import { isMissingObject } from '@/lib/storage/missing'
import { getStorageProviderForTarget } from '@/lib/storage/target-provider'
import { parseStorageTarget, sameStorageTarget } from '@/lib/storage/targets'

import { clearFailedExpiration } from './expiry'
import { expiryPassed } from './expiry-notice'
import { hashFilePassword } from './password-hash'
import { newFilePasswordSchema } from './password-policy'

const logger = loggers.files

/**
 * Whose authority a file change runs under. The route has already checked
 * the permission: `files.share` or `files.delete` for the owner,
 * `content.update` or `content.delete` for a moderator.
 */
export type FileAuthority =
  /** The signed-in account; another account's file is missing, as one that never existed. */
  | { as: 'owner'; userId: string }
  /** A moderator acting on one account's files; any other file is missing. */
  | { as: 'moderator'; accountId: string }

/** An empty or null password removes protection. */
export const fileSettingsSchema = z.object({
  visibility: z.enum(['PUBLIC', 'PRIVATE']).optional(),
  password: newFilePasswordSchema.nullable().optional(),
})

export type FileSettings = z.infer<typeof fileSettingsSchema>

export interface AccountFileQuery {
  page: number
  limit: number
  /** Matched in the name or the extracted text, ignoring case. */
  search: string
  /** `PUBLIC` or `PRIVATE` in any letter case; empty for both. */
  visibility: string
  /** A MIME type prefix, such as `image/`. */
  type: string
}

const managedFileSelect = {
  id: true,
  name: true,
  userId: true,
  path: true,
  size: true,
  uploadOptions: true,
} satisfies Prisma.FileSelect

const accountFileSelect = {
  id: true,
  name: true,
  mimeType: true,
  size: true,
  visibility: true,
  uploadedAt: true,
  urlPath: true,
  isPaste: true,
  password: true,
} satisfies Prisma.FileSelect

/** Moderators reach a file only through the account that owns it. */
function fileWhere(
  authority: FileAuthority,
  id: string
): Prisma.FileWhereUniqueInput {
  return authority.as === 'moderator'
    ? { id, userId: authority.accountId }
    : { id }
}

async function findManagedFile(
  authority: FileAuthority,
  where: Prisma.FileWhereUniqueInput
) {
  const file = await prisma.file.findUnique({
    where,
    select: managedFileSelect,
  })
  // Another account's file answers as a missing one, so an ID never tells
  // whether a file exists.
  if (!file || (authority.as === 'owner' && file.userId !== authority.userId))
    throw new HttpError(404, 'File not found')
  return file
}

const missing = prismaAnswers({ P2025: new HttpError(404, 'File not found') })

/** A file deleted after its lookup answers as a missing one, not as a failure. */
function refuseDeleted(error: unknown): never {
  throw missing(error) ?? error
}

/**
 * Answers the stored file with `hasPassword` in place of the password hash, and
 * without the text read from it: changing a file doesn't include reading it.
 */
export async function updateFileSettings(
  authority: FileAuthority,
  id: string,
  { visibility, password }: FileSettings
) {
  const where = fileWhere(authority, id)
  const { userId, uploadOptions } = await findManagedFile(authority, where)
  if (visibility === 'PUBLIC' && expiryPassed(uploadOptions))
    await clearFailedExpiration(userId, id)
  const data: Prisma.FileUpdateInput = {}
  if (visibility) data.visibility = visibility
  if (password !== undefined) data.password = await hashFilePassword(password)
  const {
    password: passwordHash,
    ocrText: _ocrText,
    ...file
  } = await prisma.file.update({ where, data }).catch(refuseDeleted)
  return { ...file, hasPassword: Boolean(passwordHash) }
}

/**
 * Commit the deletion, quota change and a retry together. Try storage as soon
 * as the commit succeeds. A crash or storage outage leaves the retry in place.
 */
export async function deleteFile(authority: FileAuthority, id: string) {
  const where = fileWhere(authority, id)
  const { userId, name } = await findManagedFile(authority, where)
  setAuditTarget({ type: 'file', id, name })
  const active = await getStorageProvider().catch(() => null)
  const { file, target, job } = await prisma.$transaction(async (tx) => {
    // Keep the global User -> File lock order, and use the exact row removed.
    await lockUserRow(tx, userId)
    const file = await tx.file.delete({ where }).catch(refuseDeleted)
    await tx.user.update({
      where: { id: userId },
      data: { storageUsed: { decrement: file.size } },
    })
    // As with deleteFiles, only legacy rows with no recorded target use the
    // active provider. Unknown targets stay queued for operator recovery.
    const target =
      file.storageTarget === null
        ? (active?.target ?? null)
        : parseStorageTarget(file.storageTarget)
    const job = await tx.storageDeletion.create({
      data: {
        ownerId: userId,
        path: file.path,
        provider: target?.provider ?? 'unknown',
        target: target ?? {},
        availableAt: new Date(Date.now() + STORAGE_DELETION_RETRY_MS),
      },
      select: { id: true },
    })
    return { file, target, job }
  })
  try {
    if (!target) throw new Error('Storage provenance is unknown')
    const storage =
      active && sameStorageTarget(target, active.target)
        ? active
        : await getStorageProviderForTarget(target)
    try {
      await storage.deleteFile(file.path)
    } catch (error) {
      if (!isMissingObject(error)) throw error
    }
  } catch (error) {
    await recordAudit({
      action: 'storage.delete_failed',
      category: 'storage',
      outcome: 'failure',
      targetType: 'file',
      targetId: file.id,
      targetName: file.name,
      details: {
        reason: 'Storage deletion failed; file metadata deletion continues',
        ownerId: file.userId,
      },
    })
    logger.error('Error deleting file from storage', error, {
      fileId: file.id,
      filePath: file.path,
    })
    return
  }
  // An unacknowledged job can safely run again. A worker that already
  // claimed it owns its lease and will acknowledge the missing object.
  await prisma.storageDeletion
    .deleteMany({
      where: { id: job.id, status: 'pending' },
    })
    .catch(() => {
      logger.warn('Could not clear the storage deletion retry', {
        jobId: job.id,
      })
    })
  await recordAudit({
    action: 'storage.deleted',
    category: 'storage',
    targetType: 'file',
    targetId: file.id,
    targetName: file.name,
  })
}

/**
 * Delete several files of an account at once, as deleting a folder with its
 * files does: the records go together, or none does, and the storage cleanup
 * queue removes the bytes. Answers the IDs it deleted; those of missing files
 * and of other accounts' files are left out.
 */
export async function deleteFiles(userId: string, fileIds: string[]) {
  const active = await getStorageProvider().then(
    (storage) => storage.target,
    () => null
  )
  const deleted = await prisma.$transaction(async (tx) => {
    await lockUserRow(tx, userId)
    return deleteAssociatedFiles(tx, userId, { fileIds }, null, active)
  })
  if (deleted.length) wakeIntervalWorker('storage-deletion')
  return deleted
}

/** Visibility names match in any letter case, as in the owner's list; anything else is refused. */
function visibilityFilter(value: string): FileVisibility | undefined {
  if (!value) return undefined
  const visibility = value.toUpperCase()
  if (visibility !== 'PUBLIC' && visibility !== 'PRIVATE')
    throw new HttpError(400, 'visibility must be public or private')
  return visibility
}

/**
 * A file in `listAccountFiles` as `GET /api/users/{id}/files` sends it. The
 * stored visibility of a password-protected file isn't sent.
 */
export type AccountFile = Omit<
  Prisma.FileGetPayload<{ select: typeof accountFileSelect }>,
  'password' | 'visibility' | 'uploadedAt'
> & {
  visibility: FileVisibility | 'PROTECTED'
  uploadedAt: string
}

/**
 * One page of an account's files for moderators, newest first: 10 unless
 * asked, at most 100. A password-protected file reports the visibility
 * `PROTECTED`, which the Users screen reads; no hash is sent.
 */
export async function listAccountFiles(
  accountId: string,
  query: AccountFileQuery
) {
  const { files, pagination } = await accountFilesPage(accountId, query)
  return {
    files: files.map(({ hasPassword, ...file }) => ({
      ...file,
      visibility: hasPassword ? ('PROTECTED' as const) : file.visibility,
    })),
    pagination,
  }
}

/**
 * The page `listAccountFiles` sends, with each file's stored visibility and
 * whether it has a password kept apart, for the MCP moderator mode, which
 * reports both as the owner's list does. No hash is returned.
 */
export async function accountFilesPage(
  accountId: string,
  query: AccountFileQuery
) {
  const visibility = visibilityFilter(query.visibility)
  if (query.search.includes('\0') || query.type.includes('\0')) {
    const { page, pages, limit } = pageWindow(0, query, {
      defaultLimit: 10,
      maxLimit: 100,
    })
    return { files: [], pagination: { total: 0, pages, page, limit } }
  }
  const search = {
    contains: escapeLike(query.search),
    mode: 'insensitive' as const,
  }
  const where: Prisma.FileWhereInput = {
    userId: accountId,
    ...(query.search ? { OR: [{ name: search }, { ocrText: search }] } : {}),
    ...(visibility ? { visibility } : {}),
    ...(query.type ? { mimeType: { startsWith: escapeLike(query.type) } } : {}),
  }
  return readSnapshot(async (tx) => {
    const total = await tx.file.count({ where })
    const { page, pages, limit, skip } = pageWindow(total, query, {
      defaultLimit: 10,
      maxLimit: 100,
    })
    const files = await tx.file.findMany({
      where,
      orderBy: [{ uploadedAt: 'desc' }, { id: 'asc' }],
      skip,
      take: limit,
      select: accountFileSelect,
    })
    return {
      files: files.map(({ password, ...file }) => ({
        ...file,
        hasPassword: Boolean(password),
      })),
      pagination: { total, pages, page, limit },
    }
  })
}
