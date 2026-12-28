import { Prisma } from '@prisma/client'

import { recordAuditMany } from '@/lib/audit'
import type { AuthenticatedUser } from '@/lib/auth/api-auth'
import { utc } from '@/lib/database/utc'
import { HttpError } from '@/lib/http/errors'
import { hasPermission } from '@/lib/permissions/catalog'
import type { StorageTarget } from '@/lib/storage/targets'

type Caller = Pick<AuthenticatedUser, 'credential' | 'permissions'>

function parseCount(values: string[], allowZero: boolean, message: string) {
  const valid =
    values.length === 1 &&
    (allowZero ? /^(0|[1-9]\d*)$/ : /^[1-9]\d*$/).test(values[0]) &&
    Number.isSafeInteger(Number(values[0]))
  if (!valid) throw new HttpError(400, message)
  return Number(values[0])
}

export function confirmedFolderContents(request: Request, user: Caller) {
  const params = new URL(request.url).searchParams
  const values = params.getAll('deleteSubfolders')
  if (!values.length && !params.has('deleteFiles')) return undefined
  const subfolders = parseCount(
    values,
    true,
    'Confirm the number of subfolders to delete.'
  )
  const files = confirmedFileCount(request, user, subfolders > 0)
  if (files === undefined)
    throw new HttpError(400, 'Confirm the number of files to delete.')
  return { files, subfolders }
}

export function confirmedFileCount(
  request: Request,
  user: Caller,
  allowEmpty = false
) {
  const values = new URL(request.url).searchParams.getAll('deleteFiles')
  if (!values.length) return undefined
  if (user.credential !== 'session' || !hasPermission(user, 'files.delete'))
    throw new HttpError(
      403,
      'You do not have permission to delete these files.'
    )
  return parseCount(
    values,
    allowEmpty,
    'Confirm the number of files to delete.'
  )
}

/** Caller holds the owner row lock. Queue only the objects actually removed,
 * in the same transaction as the quota change and folder or tag removal. */
export async function deleteAssociatedFiles(
  tx: Prisma.TransactionClient,
  userId: string,
  source: { folderIds: string[] } | { tagId: string } | { fileIds: string[] },
  /** How many files the request confirmed; null when it listed them. */
  expected: number | null,
  /** Where files from before their storage was recorded are taken to be. */
  assumed: StorageTarget | null = null
): Promise<string[]> {
  const membership =
    'fileIds' in source
      ? Prisma.sql`f.id = ANY(${source.fileIds}::text[])`
      : 'folderIds' in source
        ? Prisma.sql`f."vaultFolderId" = ANY(${source.folderIds}::text[])`
        : Prisma.sql`EXISTS (
        SELECT 1 FROM "VaultFileTag" link
        WHERE link."fileId" = f.id AND link."tagId" = ${source.tagId} AND NOT link.excluded
      )`
  const now = utc(new Date())
  const removed = await tx.$queryRaw<
    { id: string; name: string; size: number }[]
  >`
    WITH removed AS (
      DELETE FROM "File" f WHERE f."userId" = ${userId} AND ${membership}
      RETURNING id, name, "userId", path, size,
        COALESCE("storageTarget", ${assumed && JSON.stringify(assumed)}::jsonb) AS "storageTarget"
    ), queued AS (
      INSERT INTO "StorageDeletion" (id, "ownerId", path, provider, target,
        "availableAt", "createdAt", "updatedAt")
      SELECT gen_random_uuid()::text, "userId", path,
        CASE WHEN "storageTarget"->>'provider' IN ('local', 's3')
          THEN "storageTarget"->>'provider' ELSE 'unknown' END,
        COALESCE("storageTarget", '{}'::jsonb), ${now}, ${now}, ${now}
      FROM removed
    )
    SELECT id, name, size FROM removed
  `
  if (expected !== null && removed.length !== expected)
    throw new HttpError(
      409,
      'The file count changed. Refresh and review the files before deleting.'
    )
  // Raw DELETE bypasses Prisma's change events. Use the same transaction
  // buffer so a rollback discards these and a commit flushes them in batches.
  await recordAuditMany(
    removed.map(({ id, name }) => ({
      action: 'file.delete',
      category: 'files',
      actorId: userId,
      targetType: 'file',
      targetId: id,
      targetName: name,
    }))
  )
  const ids = removed.map((file) => file.id)
  if (!ids.length) return ids
  await tx.user.update({
    where: { id: userId },
    data: {
      storageUsed: {
        decrement: removed.reduce((total, file) => total + file.size, 0),
      },
    },
  })
  return ids
}
