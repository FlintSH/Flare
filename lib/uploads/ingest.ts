import { apiRequest } from '@/lib/client/request'
import { ENSURE_FOLDERS_MAX_PATHS } from '@/lib/folders/constants'

import {
  type DroppedUploadItem,
  folderSegmentsOf,
  uniqueFolderPaths,
} from './drop-entries'
import type { FolderRef, TrayItemInput, TraySettings, UploadTray } from './tray'

export type IngestSettings = TraySettings

export interface IngestResult {
  readonly refused: number
  readonly folderError: string | null
  readonly createdFolders: boolean
}

type FolderIngestArgs = {
  tray: UploadTray
  settings: IngestSettings
  canCreateFolders: boolean
  baseFolderId: string | null
}

const NO_FOLDERS = { folderError: null, createdFolders: false } as const

/**
 * Ensures every relative folder path in `paths` exists beneath `parentId`,
 * batching up to {@link ENSURE_FOLDERS_MAX_PATHS} paths per request so parents
 * exist before children.
 */
async function ensureDroppedFolders(
  parentId: string | null,
  paths: readonly string[][]
) {
  const resolved = new Map<string, FolderRef>()
  for (let i = 0; i < paths.length; i += ENSURE_FOLDERS_MAX_PATHS) {
    const data = await apiRequest<{ folders: Record<string, FolderRef> }>(
      '/api/folders/ensure',
      {
        method: 'POST',
        body: { parentId, paths: paths.slice(i, i + ENSURE_FOLDERS_MAX_PATHS) },
        fallback: 'Could not create the dropped folders.',
      }
    )
    for (const [key, { id, name }] of Object.entries(data.folders))
      resolved.set(key, { id, name })
  }
  return resolved
}

/**
 * Creates or reuses the folders dropped items came in. When it can't, says
 * why, and the files upload flat.
 */
async function droppedFolders(
  items: readonly { readonly relativePath?: string | null }[],
  {
    canCreateFolders,
    baseFolderId,
  }: Pick<FolderIngestArgs, 'canCreateFolders' | 'baseFolderId'>
) {
  const paths = canCreateFolders ? uniqueFolderPaths(items) : []
  let folders = new Map<string, FolderRef>()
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
  maxSize,
  ...args
}: FolderIngestArgs & {
  items: readonly DroppedUploadItem[]
  maxSize: number | null
}): Promise<IngestResult> {
  const { tray, settings } = args
  if ('held' in settings) {
    return {
      refused: tray.addItems(items, maxSize, settings).length,
      ...NO_FOLDERS,
    }
  }
  const { folderOf, rootFolder, result } = await droppedFolders(items, args)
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
export async function releaseHeldUploadItems(
  args: FolderIngestArgs
): Promise<Omit<IngestResult, 'refused'>> {
  const { tray, settings } = args
  if ('held' in settings) {
    tray.release(settings)
    return NO_FOLDERS
  }
  const held = tray.getState().files.filter((file) => file.status === 'held')
  const { folderOf, rootFolder, result } = await droppedFolders(held, args)
  const folderByKey = new Map<number, FolderRef>()
  for (const { key, relativePath } of held) {
    const folder = folderOf(relativePath)
    if (folder) folderByKey.set(key, folder)
  }
  tray.release(settings, { folderByKey, rootFolder })
  return result
}
