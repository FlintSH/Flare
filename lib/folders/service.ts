import type { Prisma } from '@prisma/client'

import { recordAuditMany } from '@/lib/audit'
import { lockUserRow } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { HttpError } from '@/lib/http/errors'
import { deleteAssociatedFiles } from '@/lib/library/delete-files'
import { nameKey } from '@/lib/library/names'
import { newLinkToken } from '@/lib/security/link-token'
import { removeFolderFromSavedSettings } from '@/lib/uploads/saved-references'

import { FOLDER_NAME_MAX_LENGTH, type FolderView } from './constants'
import type { EnsureFoldersInput, FolderInput, FolderUpdate } from './schema'
import { folderTreeIds } from './tree'

const folderFields = {
  id: true,
  name: true,
  parentId: true,
  shareToken: true,
} satisfies Prisma.VaultFolderSelect

export async function listFolders(userId: string) {
  // Keep the folder and count on one snapshot. Group only this account's
  // files, so the join doesn't count every folder on the instance.
  return prisma.$queryRaw<FolderView[]>`
    SELECT folder.id, folder.name, folder."parentId", folder."shareToken",
      COALESCE(totals.files, 0) AS "fileCount"
    FROM "VaultFolder" folder
    LEFT JOIN (
      SELECT "vaultFolderId", count(*)::int AS files
      FROM "File" WHERE "userId" = ${userId} AND "vaultFolderId" IS NOT NULL
      GROUP BY "vaultFolderId"
    ) totals ON totals."vaultFolderId" = folder.id
    WHERE folder."userId" = ${userId}
    ORDER BY folder."normalizedName", folder.id
  `
}

/** The caller must hold the owner's row lock when using this before a write. */
export async function validateOwnedFolderId(
  userId: string,
  folderId: string | null,
  transaction?: Prisma.TransactionClient
): Promise<string | null> {
  if (folderId === null) return null
  const folder = await (transaction ?? prisma).vaultFolder.findFirst({
    where: { id: folderId, userId },
    select: { id: true },
  })
  if (!folder) throw new HttpError(404, 'Folder not found.')
  return folder.id
}

/**
 * Adds a folder in the caller's transaction, which holds the owner's row lock
 * and has checked that the parent is theirs. `name` is already normalized.
 */
export function insertFolder<Select extends Prisma.VaultFolderSelect>(
  tx: Prisma.TransactionClient,
  userId: string,
  { name, parentId }: { name: string; parentId: string | null },
  select: Select
) {
  return tx.vaultFolder.create({
    data: { userId, name, normalizedName: nameKey(name), parentId },
    select,
  })
}

export async function createFolder(
  userId: string,
  input: FolderInput
): Promise<FolderView> {
  return prisma.$transaction(async (tx) => {
    await lockUserRow(tx, userId)
    await validateOwnedFolderId(userId, input.parentId, tx)
    return {
      ...(await insertFolder(tx, userId, input, folderFields)),
      fileCount: 0,
    }
  })
}

/**
 * Turns one dropped OS directory segment into a valid VaultFolder name:
 * strips control chars and slashes, avoids reserved `.`/`..`, and caps at
 * {@link FOLDER_NAME_MAX_LENGTH} characters.
 */
export function sanitizeFolderSegment(raw: string): string {
  const cleaned = raw
    .normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/[\\/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  let bounded = ''
  for (const ch of cleaned) {
    if (bounded.length + ch.length > FOLDER_NAME_MAX_LENGTH) break
    bounded += ch
  }
  bounded = bounded.trim()
  if (!bounded || bounded === '.' || bounded === '..') return 'Folder'
  return bounded
}

type EnsuredFolder = Pick<FolderView, 'id' | 'name' | 'parentId'>

/**
 * Ensures a batch of relative folder paths exists beneath `input.parentId` in
 * a single atomic transaction, reusing any folders that already exist and
 * creating only the missing ones. Keys in the returned map match each input
 * path joined by `/`.
 */
export async function ensureFolderPaths(
  userId: string,
  input: EnsureFoldersInput
): Promise<{ folders: Record<string, EnsuredFolder> }> {
  return prisma.$transaction(
    async (tx) => {
      await lockUserRow(tx, userId)
      const rootParentId = await validateOwnedFolderId(
        userId,
        input.parentId,
        tx
      )

      const existing = await tx.vaultFolder.findMany({
        where: { userId },
        select: { id: true, name: true, normalizedName: true, parentId: true },
      })
      const keyOf = (parentId: string | null, normalized: string) =>
        `${parentId ?? ''}\0${normalized}`
      const lookup = new Map<string, EnsuredFolder>(
        existing.map(({ normalizedName, ...folder }) => [
          keyOf(folder.parentId, normalizedName),
          folder,
        ])
      )

      const resolved: Record<string, EnsuredFolder> = Object.create(null)
      for (const segments of input.paths) {
        let parentId: string | null = rootParentId
        const prefix: string[] = []
        for (const rawSegment of segments) {
          prefix.push(rawSegment)
          const name = sanitizeFolderSegment(rawSegment)
          const key = keyOf(parentId, nameKey(name))
          let found = lookup.get(key)
          if (!found) {
            found = await insertFolder(
              tx,
              userId,
              { name, parentId },
              { id: true, name: true, parentId: true }
            )
            lookup.set(key, found)
          }
          parentId = found.id
          resolved[prefix.join('/')] = found
        }
      }

      return { folders: resolved }
    },
    { timeout: 30_000, maxWait: 10_000 }
  )
}

async function subtreeIds(
  tx: Prisma.TransactionClient,
  userId: string,
  id: string
) {
  const folders = await tx.vaultFolder.findMany({
    where: { userId },
    select: { id: true, parentId: true },
  })
  return folderTreeIds(id, folders)
}

/**
 * Renames a folder, moves it under another parent (or to the top level, with
 * a null `parentId`), or changes its public link. Its files, subfolders and
 * link move with it. Two folders in one place cannot share a name; the
 * database refuses that, and the folder routes word the refusal.
 */
export async function updateFolder(
  userId: string,
  id: string,
  input: FolderUpdate
): Promise<FolderView> {
  return prisma.$transaction(async (tx) => {
    await lockUserRow(tx, userId)
    const current = await tx.vaultFolder.findFirst({
      where: { id, userId },
      select: { id: true, shareToken: true, parentId: true },
    })
    if (!current) throw new HttpError(404, 'Folder not found.')
    const moves =
      input.parentId !== undefined && input.parentId !== current.parentId
    if (moves && input.parentId) {
      await validateOwnedFolderId(userId, input.parentId, tx)
      if ((await subtreeIds(tx, userId, id)).has(input.parentId))
        throw new HttpError(
          400,
          'A folder cannot be moved into itself or one of its subfolders.'
        )
    }
    const { _count, ...folder } = await tx.vaultFolder.update({
      where: { id, userId },
      data: {
        ...(input.name !== undefined
          ? { name: input.name, normalizedName: nameKey(input.name) }
          : {}),
        ...(moves ? { parentId: input.parentId } : {}),
        ...(input.sharing !== undefined
          ? {
              shareToken: input.sharing
                ? (current.shareToken ?? newLinkToken())
                : null,
            }
          : {}),
      },
      select: {
        ...folderFields,
        _count: { select: { files: { where: { userId } } } },
      },
    })
    return { ...folder, fileCount: _count.files }
  })
}

/**
 * Promote contents by default. A confirmed deletion removes the entire tree.
 */
export async function deleteFolder(
  userId: string,
  id: string,
  contents?: { files: number; subfolders: number }
) {
  return prisma.$transaction(async (tx) => {
    await lockUserRow(tx, userId)
    const folder = await tx.vaultFolder.findFirst({
      where: { id, userId },
      select: { id: true, parentId: true },
    })
    if (!folder) throw new HttpError(404, 'Folder not found.')
    if (contents) {
      const ids = await subtreeIds(tx, userId, id)
      if (ids.size !== contents.subfolders + 1)
        throw new HttpError(
          409,
          'The subfolder count changed. Refresh and review the folder before deleting.'
        )
      const folderIds = [...ids]
      await deleteAssociatedFiles(tx, userId, { folderIds }, contents.files)
      // One statement satisfies the self-referencing parent constraint even
      // when a child has the same name as a folder outside the tree.
      const deleted = await tx.$queryRaw<
        { id: string; name: string }[]
      >`DELETE FROM "VaultFolder" WHERE "userId" = ${userId} AND id = ANY(${folderIds}::text[]) RETURNING id,name`
      await recordAuditMany(
        deleted.map(({ id, name }) => ({
          action: 'folder.delete',
          category: 'folders',
          actorId: userId,
          targetType: 'folder',
          targetId: id,
          targetName: name,
        }))
      )
      await removeFolderFromSavedSettings(tx, userId, ids)
      return
    }
    const children = await tx.vaultFolder.findMany({
      where: { userId, parentId: id },
      select: { normalizedName: true },
    })
    if (children.length) {
      const conflict = await tx.vaultFolder.findFirst({
        where: {
          userId,
          parentId: folder.parentId,
          id: { not: id },
          normalizedName: { in: children.map((child) => child.normalizedName) },
        },
        select: { id: true },
      })
      if (conflict)
        throw new HttpError(
          409,
          'A subfolder has the same name as a folder one level up. Rename it before deleting this folder.'
        )
      // A child may have the same name as this folder. Release the name before
      // reparenting it; slash-containing names cannot be created through the API.
      await tx.vaultFolder.update({
        where: { id, userId },
        data: { normalizedName: `/deleted/${id}` },
      })
      await tx.vaultFolder.updateMany({
        where: { userId, parentId: id },
        data: { parentId: folder.parentId },
      })
    }
    await tx.file.updateMany({
      where: { userId, folderId: id },
      data: { folderId: folder.parentId },
    })
    await tx.vaultFolder.delete({ where: { id, userId } })
    // Upload profiles and tokens that filed uploads here stop naming it.
    await removeFolderFromSavedSettings(tx, userId, new Set([id]))
  })
}

export async function moveFilesToFolder(
  userId: string,
  input: { fileIds: string[]; folderId: string | null }
): Promise<number> {
  const fileIds = [...new Set(input.fileIds)]
  return prisma.$transaction(async (tx) => {
    await lockUserRow(tx, userId)
    await validateOwnedFolderId(userId, input.folderId, tx)
    const changed = await tx.file.updateMany({
      where: { id: { in: fileIds }, userId },
      data: { folderId: input.folderId },
    })
    // Some are another account's, or gone: roll back the partial move.
    if (changed.count !== fileIds.length)
      throw new HttpError(404, 'One or more files are unavailable.')
    return changed.count
  })
}
