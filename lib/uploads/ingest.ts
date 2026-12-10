import type { UploadOptions } from './client'
import {
  type DroppedUploadItem,
  folderSegmentsOf,
  uniqueFolderPaths,
} from './drop-entries'
import { ensureDroppedFolders } from './folder-sync'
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
  if (!items.length) {
    return { refused: 0, folderError: null, createdFolders: false }
  }

  if ('held' in settings) {
    const tooLarge = tray.addItems(items, maxSize, settings)
    return {
      refused: tooLarge.length,
      folderError: null,
      createdFolders: false,
    }
  }

  const paths = canCreateFolders ? uniqueFolderPaths(items) : []
  if (!paths.length) {
    const tooLarge = tray.addItems(items, maxSize, settings)
    return {
      refused: tooLarge.length,
      folderError: null,
      createdFolders: false,
    }
  }

  let folderMap: Map<string, { id: string; name: string }>
  try {
    folderMap = await ensureDroppedFolders(baseFolderId, paths)
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : 'Could not create the dropped folders. Uploading files flat instead.'
    const tooLarge = tray.addItems(items, maxSize, settings)
    return {
      refused: tooLarge.length,
      folderError: message,
      createdFolders: false,
    }
  }

  // If every folder item belongs to one top-level dropped directory, expose it
  // so the batch header offers "Open <folder>" once files finish.
  const topSegments = new Set<string>()
  for (const path of paths) {
    if (path[0]) topSegments.add(path[0])
  }
  const singleTop = topSegments.size === 1 ? [...topSegments][0]! : null
  const rootFolder = singleTop ? (folderMap.get(singleTop) ?? null) : null

  const mapped: TrayItemInput[] = items.map((item) => {
    const segments = folderSegmentsOf(item.relativePath)
    if (!segments.length) return item
    const folder = folderMap.get(segments.join('/'))
    if (!folder) return item
    return {
      ...item,
      options: { ...settings.options, folderId: folder.id },
      outcome: settings.outcome ? { ...settings.outcome, folder } : undefined,
    }
  })

  const tooLarge = tray.addItems(mapped, maxSize, {
    ...settings,
    rootFolder,
  })
  return {
    refused: tooLarge.length,
    folderError: null,
    createdFolders: folderMap.size > 0,
  }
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
}): Promise<{
  readonly folderError: string | null
  readonly createdFolders: boolean
}> {
  if ('held' in settings) {
    tray.release(settings)
    return { folderError: null, createdFolders: false }
  }

  const held = tray.getState().files.filter((file) => file.status === 'held')
  if (!held.length) return { folderError: null, createdFolders: false }

  const paths = canCreateFolders ? uniqueFolderPaths(held) : []
  if (!paths.length) {
    tray.release(settings)
    return { folderError: null, createdFolders: false }
  }

  let folderMap: Map<string, { id: string; name: string }>
  try {
    folderMap = await ensureDroppedFolders(baseFolderId, paths)
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : 'Could not create the dropped folders. Uploading files flat instead.'
    tray.release(settings)
    return { folderError: message, createdFolders: false }
  }

  const topSegments = new Set<string>()
  for (const path of paths) {
    if (path[0]) topSegments.add(path[0])
  }
  const singleTop = topSegments.size === 1 ? [...topSegments][0]! : null
  const rootFolder = singleTop ? (folderMap.get(singleTop) ?? null) : null

  const folderByKey = new Map<
    number,
    { readonly id: string; readonly name: string }
  >()
  for (const item of held) {
    const segments = folderSegmentsOf(item.relativePath)
    if (!segments.length) continue
    const folder = folderMap.get(segments.join('/'))
    if (folder) folderByKey.set(item.key, folder)
  }

  tray.release(settings, { folderByKey, rootFolder })
  return { folderError: null, createdFolders: folderMap.size > 0 }
}
