import { Prisma } from '@prisma/client'

import type { AuthenticatedUser } from '@/lib/auth/api-auth'
import { HttpError } from '@/lib/http/errors'
import { hasPermission } from '@/lib/permissions/catalog'

/** Only a browser confirmation with a positive file count opts in. */
export function confirmedFileCount(
  request: Request,
  user: Pick<AuthenticatedUser, 'credential' | 'permissions'>
) {
  const values = new URL(request.url).searchParams.getAll('deleteFiles')
  if (!values.length) return undefined
  if (user.credential !== 'session' || !hasPermission(user, 'files.delete'))
    throw new HttpError(
      403,
      'You do not have permission to delete these files.'
    )
  if (
    values.length !== 1 ||
    !/^[1-9]\d*$/.test(values[0]) ||
    !Number.isSafeInteger(Number(values[0]))
  )
    throw new HttpError(400, 'Confirm the number of files to delete.')
  return Number(values[0])
}

/** Caller holds the owner row lock. Queue only the objects actually removed,
 * in the same transaction as the quota change and folder or tag removal. */
export async function deleteAssociatedFiles(
  tx: Prisma.TransactionClient,
  userId: string,
  source: { folderId: string } | { tagId: string },
  expected: number
) {
  const membership =
    'folderId' in source
      ? Prisma.sql`f."vaultFolderId" = ${source.folderId}`
      : Prisma.sql`EXISTS (
        SELECT 1 FROM "VaultFileTag" link
        WHERE link."fileId" = f.id AND link."tagId" = ${source.tagId} AND NOT link.excluded
      )`
  const [removed] = await tx.$queryRaw<{ count: bigint; size: number }[]>`
    WITH removed AS (
      DELETE FROM "File" f WHERE f."userId" = ${userId} AND ${membership}
      RETURNING "userId", path, "storageTarget", size
    ), queued AS (
      INSERT INTO "StorageDeletion" (id, "ownerId", path, provider, target, "updatedAt")
      SELECT gen_random_uuid()::text, "userId", path,
        CASE WHEN "storageTarget"->>'provider' IN ('local', 's3')
          THEN "storageTarget"->>'provider' ELSE 'unknown' END,
        COALESCE("storageTarget", '{}'::jsonb), NOW()
      FROM removed
    )
    SELECT COUNT(*) AS count, COALESCE(SUM(size), 0) AS size FROM removed
  `
  if (Number(removed.count) !== expected)
    throw new HttpError(
      409,
      'The file count changed. Refresh and review the files before deleting.'
    )
  await tx.user.update({
    where: { id: userId },
    data: { storageUsed: { decrement: removed.size } },
  })
}
