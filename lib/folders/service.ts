import { Prisma } from '@prisma/client'
import { randomBytes } from 'node:crypto'

import { recordAuditMany } from '@/lib/audit'
import { lockFileRows, lockUserRow } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import type {
  EnsureFoldersInput,
  FolderInput,
  FolderUpdate,
  FolderView,
} from '@/lib/folders/schema'
import { FOLDER_NAME_MAX_LENGTH } from '@/lib/folders/schema'
import { folderTreeIds } from '@/lib/folders/tree'
import { HttpError } from '@/lib/http/errors'
import { deleteAssociatedFiles } from '@/lib/library/delete-files'
import { nameKey } from '@/lib/library/names'
import { removeFolderFromSavedSettings } from '@/lib/uploads/saved-references'

export class FolderError extends HttpError {
  constructor(message: string, status = 400) {
    super(status, message)
    this.name = 'FolderError'
  }
}

export const folderViewSelect = {
  id: true,
  name: true,
  parentId: true,
  shareToken: true,
  _count: { select: { files: true } },
} satisfies Prisma.VaultFolderSelect

export function folderView(
  folder: Prisma.VaultFolderGetPayload<{ select: typeof folderViewSelect }>
): FolderView {
  return {
    id: folder.id,
    name: folder.name,
    parentId: folder.parentId,
    shareToken: folder.shareToken,
    fileCount: folder._count.files,
  }
}

export async function listFolders(userId: string) {
  // The counts come from a second query limited to this account's files.
  // Selecting `_count` with the list made PostgreSQL group the files of every
  // account on the instance before joining this account's folders.
  const { _count: _, ...fields } = folderViewSelect
  const [folders, counts] = await Promise.all([
    prisma.vaultFolder.findMany({
      where: { userId },
      orderBy: [{ normalizedName: 'asc' }, { id: 'asc' }],
      select: fields,
    }),
    prisma.file.groupBy({
      by: ['folderId'],
      where: { userId, folderId: { not: null } },
      _count: { _all: true },
    }),
  ])
  const files = new Map(
    counts.map((count) => [count.folderId, count._count._all])
  )
  return folders.map((folder) =>
    folderView({ ...folder, _count: { files: files.get(folder.id) ?? 0 } })
  )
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
  if (!folder) throw new FolderError('Folder not found.', 404)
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

export async function createFolder(userId: string, input: FolderInput) {
  return prisma.$transaction(async (tx) => {
    await lockUserRow(tx, userId)
    await validateOwnedFolderId(userId, input.parentId, tx)
    return folderView(await insertFolder(tx, userId, input, folderViewSelect))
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
  const bounded = cleaned.slice(0, FOLDER_NAME_MAX_LENGTH).trim()
  if (!bounded || bounded === '.' || bounded === '..') return 'Folder'
  return bounded
}

/**
 * Ensures a batch of relative folder paths exists beneath `input.parentId` in
 * a single atomic transaction, reusing any folders that already exist and
 * creating only the missing ones. Keys in the returned map match each input
 * path joined by `/`.
 */
export async function ensureFolderPaths(
  userId: string,
  input: EnsureFoldersInput
): Promise<{ folders: Record<string, FolderView> }> {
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
        select: {
          id: true,
          name: true,
          normalizedName: true,
          parentId: true,
          shareToken: true,
        },
      })
      const lookup = new Map<
        string,
        {
          id: string
          name: string
          parentId: string | null
          shareToken: string | null
        }
      >()
      const keyOf = (parentId: string | null, normalized: string) =>
        `${parentId ?? ''}\0${normalized}`
      for (const folder of existing) {
        lookup.set(keyOf(folder.parentId, folder.normalizedName), {
          id: folder.id,
          name: folder.name,
          parentId: folder.parentId,
          shareToken: folder.shareToken,
        })
      }

      const resolved: Record<string, FolderView> = {}
      for (const segments of input.paths) {
        let parentId: string | null = rootParentId
        const prefix: string[] = []
        for (const rawSegment of segments) {
          prefix.push(rawSegment)
          const name = sanitizeFolderSegment(rawSegment)
          const normalized = nameKey(name)
          const key = keyOf(parentId, normalized)
          let found = lookup.get(key)
          if (!found) {
            // react-doctor-disable-next-line react-doctor/async-await-in-loop -- child folders depend on the created parent ID inside one transaction
            const created = await insertFolder(
              tx,
              userId,
              { name, parentId },
              { id: true, name: true, parentId: true, shareToken: true }
            )
            found = created
            lookup.set(key, found)
          }
          parentId = found.id
          resolved[prefix.join('/')] = {
            id: found.id,
            name: found.name,
            parentId: found.parentId,
            shareToken: found.shareToken,
            fileCount: 0,
          }
        }
      }

      return { folders: resolved }
    },
    { timeout: 30_000, maxWait: 10_000 }
  )
}

/**
 * The folder at the end of one path beneath `parentId`, creating what is
 * missing of it, as `ensureFolderPaths` does for many. It looks up only that
 * path, in the caller's transaction, which holds the owner's row lock and has
 * checked that the parent is theirs.
 */
export async function ensureFolderPath(
  tx: Prisma.TransactionClient,
  userId: string,
  parentId: string | null,
  segments: readonly string[]
): Promise<string | null> {
  let folderId = parentId
  for (const segment of segments) {
    const name = sanitizeFolderSegment(segment)
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- each folder is looked up in the one before it
    const found = await tx.vaultFolder.findFirst({
      where: { userId, parentId: folderId, normalizedName: nameKey(name) },
      select: { id: true },
    })
    folderId = (
      found ??
      (await insertFolder(
        tx,
        userId,
        { name, parentId: folderId },
        { id: true }
      ))
    ).id
  }
  return folderId
}

/**
 * Refuses a move that would put a folder inside itself: into itself, or into
 * a folder below it. The caller holds the owner's row lock, so the tree it
 * walks up is the tree the move changes.
 */
async function assertNotInside(
  tx: Prisma.TransactionClient,
  userId: string,
  id: string,
  parentId: string
) {
  const folders = await tx.vaultFolder.findMany({
    where: { userId },
    select: { id: true, parentId: true },
  })
  const parents = new Map(folders.map((folder) => [folder.id, folder.parentId]))
  // Bounded by the number of folders, should stored data ever hold a loop.
  let current: string | null = parentId
  for (let steps = 0; current && steps <= folders.length; steps++) {
    if (current === id)
      throw new FolderError(
        'A folder cannot be moved into itself or one of its subfolders.'
      )
    current = parents.get(current) ?? null
  }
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
) {
  return prisma.$transaction(async (tx) => {
    await lockUserRow(tx, userId)
    const current = await tx.vaultFolder.findFirst({
      where: { id, userId },
      select: { id: true, shareToken: true, parentId: true },
    })
    if (!current) throw new FolderError('Folder not found.', 404)
    const moves =
      input.parentId !== undefined && input.parentId !== current.parentId
    if (moves && input.parentId) {
      await validateOwnedFolderId(userId, input.parentId, tx)
      await assertNotInside(tx, userId, id, input.parentId)
    }
    const folder = await tx.vaultFolder.update({
      where: { id, userId },
      data: {
        ...(input.name !== undefined
          ? { name: input.name, normalizedName: nameKey(input.name) }
          : {}),
        ...(moves ? { parentId: input.parentId } : {}),
        ...(input.sharing !== undefined
          ? {
              shareToken: input.sharing
                ? (current.shareToken ?? randomBytes(32).toString('base64url'))
                : null,
            }
          : {}),
      },
      select: folderViewSelect,
    })
    return folderView(folder)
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
    if (!folder) throw new FolderError('Folder not found.', 404)
    if (contents) {
      const folders = await tx.vaultFolder.findMany({
        where: { userId },
        select: { id: true, parentId: true },
      })
      const ids = folderTreeIds(id, folders)
      if (ids.size !== contents.subfolders + 1)
        throw new FolderError(
          'The subfolder count changed. Refresh and review the folder before deleting.',
          409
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
        throw new FolderError(
          'A subfolder has the same name as a folder one level up. Rename it before deleting this folder.',
          409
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
    await lockFileRows(
      tx,
      Prisma.sql`f."userId" = ${userId} AND f."vaultFolderId" = ${id}`
    )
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
    const ownedFiles = await tx.file.count({
      where: { id: { in: fileIds }, userId },
    })
    if (ownedFiles !== fileIds.length)
      throw new FolderError('One or more files are unavailable.', 404)
    await lockFileRows(tx, Prisma.sql`f."id" = ANY(${fileIds})`)
    const changed = await tx.file.updateMany({
      where: { id: { in: fileIds }, userId },
      data: { folderId: input.folderId },
    })
    // Files can also be removed by expiry workers; roll back partial moves.
    if (changed.count !== fileIds.length)
      throw new FolderError('One or more files are unavailable.', 404)
    return changed.count
  })
}
