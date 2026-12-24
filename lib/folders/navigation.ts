import type { FolderView } from './constants'

export function folderTrail(
  folders: FolderView[],
  id: string | null
): FolderView[] {
  const trail: FolderView[] = []
  const visited = new Set<string>()
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  let current = id === null ? undefined : byId.get(id)
  while (current && !visited.has(current.id)) {
    visited.add(current.id)
    trail.unshift(current)
    current = current.parentId ? byId.get(current.parentId) : undefined
  }
  return trail
}

export function folderPath(folders: FolderView[], id: string): string {
  return folderTrail(folders, id)
    .map((folder) => folder.name)
    .join(' / ')
}

/** What stands for a file's folder: its name, or why there is none. */
export function folderValue(
  folderId: string | null | undefined,
  { folders, loading }: { folders: FolderView[]; loading: boolean }
) {
  if (!folderId) return 'Unfiled'
  return (
    folders.find(({ id }) => id === folderId)?.name ??
    (loading ? 'Loading folder…' : 'Folder')
  )
}
