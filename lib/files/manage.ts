import type { FileVisibility, Prisma } from '@prisma/client'
import { z } from 'zod'

import { recordAudit, setAuditTarget } from '@/lib/audit'
import { literal } from '@/lib/database/like'
import { lockUserRow } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { HttpError } from '@/lib/http/errors'
import { pageWindow } from '@/lib/http/pagination'
import { loggers } from '@/lib/logger'
import { getStorageProvider } from '@/lib/storage'

import { renameExtension } from './name'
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

export type FileSettings = z.infer<typeof fileSettingsSchema> & {
  /** `password`, hashed already by a caller that gives it to many files. */
  passwordHash?: string | null
}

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

/** Answers the whole stored file with `hasPassword` in place of the password hash. */
export async function updateFileSettings(
  authority: FileAuthority,
  id: string,
  { visibility, password, passwordHash }: FileSettings
) {
  const where = fileWhere(authority, id)
  await findManagedFile(authority, where)
  const data: Prisma.FileUpdateInput = {}
  if (visibility) data.visibility = visibility
  if (passwordHash !== undefined) data.password = passwordHash
  else if (password !== undefined)
    data.password = await hashFilePassword(password)
  const { password: stored, ...file } = await prisma.file.update({
    where,
    data,
  })
  return { ...file, hasPassword: Boolean(stored) }
}

export const fileNameSchema = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1, 'Enter a file name.')
    .max(255, 'Use 255 characters or fewer.')
    .refine(
      (name) =>
        !/[\\/\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(name) &&
        !name.endsWith('.'),
      'Remove slashes, control characters and trailing periods.'
    ),
})

/** Change the display name of one of the account's files; its links stay. */
export async function renameFile(userId: string, id: string, name: string) {
  const where = { id, userId }
  const file = await prisma.file.findUnique({ where, select: { name: true } })
  if (!file) throw new HttpError(404, 'File not found')
  if (renameExtension(file.name) !== renameExtension(name))
    throw new HttpError(400, 'Keep the original file extension.')
  const result = await prisma.file.updateMany({ where, data: { name } })
  if (!result.count) throw new HttpError(404, 'File not found')
  setAuditTarget({ type: 'file', id, name })
  return { id, name }
}

/**
 * Delete a file now: its bytes from the active storage provider, then its
 * record and its size from the owner's storage use. A storage failure is
 * audited and logged, and the record is deleted anyway. Account deletion
 * queues its files' bytes in `lib/storage/deletion.ts` instead.
 */
export async function deleteFile(authority: FileAuthority, id: string) {
  const where = fileWhere(authority, id)
  const file = await findManagedFile(authority, where)
  setAuditTarget({ type: 'file', id: file.id, name: file.name })
  try {
    const storage = await getStorageProvider()
    await storage.deleteFile(file.path)
    await recordAudit({
      action: 'storage.deleted',
      category: 'storage',
      targetType: 'file',
      targetId: file.id,
      targetName: file.name,
    })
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
    logger.error('Error deleting file from storage', error as Error, {
      fileId: file.id,
      filePath: file.path,
    })
  }
  await prisma.$transaction(async (tx) => {
    // Lock the owner's row before the file row to match the global User -> File
    // lock order used by uploads, folders, expiration and account updates.
    await lockUserRow(tx, file.userId)
    await tx.file.delete({ where })
    await tx.user.update({
      where: { id: file.userId },
      data: { storageUsed: { decrement: file.size } },
    })
  })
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

/** What narrows a moderator's listing of an account's files. */
export type AccountFileFilters = Pick<
  AccountFileQuery,
  'search' | 'visibility' | 'type'
>

/** The files a moderator's listing with these filters holds. */
export function accountFilesWhere(
  accountId: string,
  query: AccountFileFilters
): Prisma.FileWhereInput {
  const visibility = visibilityFilter(query.visibility)
  const search = literal(query.search)
  return {
    userId: accountId,
    ...(search
      ? {
          OR: [
            { name: { contains: search, mode: 'insensitive' } },
            { ocrText: { contains: search, mode: 'insensitive' } },
          ],
        }
      : {}),
    ...(visibility ? { visibility } : {}),
    ...(query.type ? { mimeType: { startsWith: literal(query.type) } } : {}),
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
  const where = accountFilesWhere(accountId, query)
  const total = await prisma.file.count({ where })
  const { page, pages, limit, skip } = pageWindow(total, query, {
    defaultLimit: 10,
    maxLimit: 100,
  })
  const files = await prisma.file.findMany({
    where,
    orderBy: { uploadedAt: 'desc' },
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
}
