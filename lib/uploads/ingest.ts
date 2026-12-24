import type { UploadOptions } from './client'
import {
  type DroppedUploadItem,
  folderSegmentsOf,
  uniqueFolderPaths,
} from './drop-entries'
import { type ResolvedFolderRef, ensureDroppedFolders } from './folder-sync'
import type { TrayItemInput, TrayOutcome, UploadTray } from './tray'

export type IngestSettings =
  | {
      options: UploadOptions
      outcome?: TrayOutcome
    }
  | { held: string }

export interface IngestResult {
  readonly refused: number
  readonly folderError: string | null
  readonly createdFolders: boolean
}

/**
 * Creates or reuses the folders dropped items came in. When it can't, says
 * why, and the files upload flat.
 */
async function droppedFolders(
  items: readonly { readonly relativePath?: string | null }[],
  canCreateFolders: boolean,
  baseFolderId: string | null
) {
  const paths = canCreateFolders ? uniqueFolderPaths(items) : []
  let folders = new Map<string, ResolvedFolderRef>()
  let folderError: string | null = null
  try {
    folders = await ensureDroppedFolders(baseFolderId, paths)
  } catch (error) {
    folderError =
      error instanceof Error
        ? error.message
        : 'Could not create the dropped folders. Uploading files flat instead.'
  }
  // If every folder item belongs to one top-level dropped directory, expose it
  // so the batch header offers "Open <folder>" once files finish.
  const tops = new Set(paths.map(([top]) => top))
  const [top] = tops
  return {
    folderOf: (relativePath: string | null | undefined) =>
      folders.get(folderSegmentsOf(relativePath).join('/')),
    rootFolder: (tops.size === 1 && top && folders.get(top)) || null,
    result: { folderError, createdFolders: folders.size > 0 },
  }
}

/**
 * Adds dropped or selected files/folders to the upload tray. When folder paths
 * are present and the account may organize folders, creates/reuses the matching
 * VaultFolder tree first so nested subfolders land intact in Flare.
 */
export async function ingestUploadItems({
  items,
  tray,
  maxSize,
  settings,
  canCreateFolders,
  baseFolderId,
}: {
  items: readonly DroppedUploadItem[]
  tray: UploadTray
  maxSize: number | null
  settings: IngestSettings
  canCreateFolders: boolean
  baseFolderId: string | null
}): Promise<IngestResult> {
  if ('held' in settings) {
    const refused = tray.addItems(items, maxSize, settings).length
    return { refused, folderError: null, createdFolders: false }
  }
  const { folderOf, rootFolder, result } = await droppedFolders(
    items,
    canCreateFolders,
    baseFolderId
  )
  const mapped: TrayItemInput[] = items.map((item) => {
    const folder = folderOf(item.relativePath)
    if (!folder) return item
    return {
      ...item,
      options: { ...settings.options, folderId: folder.id },
      outcome: settings.outcome ? { ...settings.outcome, folder } : undefined,
    }
  })
  const refused = tray.addItems(mapped, maxSize, {
    ...settings,
    rootFolder,
  }).length
  return { refused, ...result }
}

/**
 * Releases held items into the upload queue, ensuring any dropped folder trees
 * carried on held items are created/reused before uploads start.
 */
export async function releaseHeldUploadItems({
  tray,
  settings,
  canCreateFolders,
  baseFolderId,
}: {
  tray: UploadTray
  settings: IngestSettings
  canCreateFolders: boolean
  baseFolderId: string | null
}): Promise<Omit<IngestResult, 'refused'>> {
  if ('held' in settings) {
    tray.release(settings)
    return { folderError: null, createdFolders: false }
  }
  const held = tray.getState().files.filter((file) => file.status === 'held')
  const { folderOf, rootFolder, result } = await droppedFolders(
    held,
    canCreateFolders,
    baseFolderId
  )
  const folderByKey = new Map<number, ResolvedFolderRef>()
  for (const { key, relativePath } of held) {
    const folder = folderOf(relativePath)
    if (folder) folderByKey.set(key, folder)
  }
  tray.release(settings, { folderByKey, rootFolder })
  return result
}
