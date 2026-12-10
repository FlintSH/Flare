'use client'

import { apiRequest } from '@/lib/client/request'
import { folderTrail } from '@/lib/folders/navigation'
import type { FolderView } from '@/lib/folders/schema'
import { LIBRARY_LISTS } from '@/lib/library/changes'

import { useLibraryList } from '@/hooks/use-library-list'

/** What a folder request that gives no reason fails with. */
export const FOLDER_REQUEST_FAILED =
  'Couldn’t update folders. Please try again.'

export function useFolders() {
  const { items, ...list } = useLibraryList<FolderView>(
    LIBRARY_LISTS.folders,
    '/api/folders'
  )
  return { folders: items, ...list }
}

/** The folders that can be chosen: none of `exclude`, nor anything inside. */
export function choosableFolders(
  folders: FolderView[],
  exclude: readonly string[] = []
) {
  if (!exclude.length) return folders
  const excluded = new Set(exclude)
  return folders.filter(
    (folder) =>
      !folderTrail(folders, folder.id).some(({ id }) => excluded.has(id))
  )
}

/**
 * Makes a folder inside `parentId`, or at the top level. The lists show it
 * once `add()` or `changed()` runs.
 */
export function createFolder(
  name: string,
  parentId: string | null,
  signal?: AbortSignal
) {
  return apiRequest<FolderView>('/api/folders', {
    body: { name, parentId },
    signal,
    fallback: FOLDER_REQUEST_FAILED,
  })
}
