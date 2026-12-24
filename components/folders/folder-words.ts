import type { FolderView } from '@/lib/folders/constants'
import { folderPath } from '@/lib/folders/navigation'

/** The toast after a folder moved: where it is now, in one line. */
export function movedFolderToast(
  folders: FolderView[],
  parentId: string | null
) {
  if (!parentId) return { title: 'Moved to the top level' }
  const path = folderPath(folders, parentId)
  // A folder the list hasn't caught up with has no path to name.
  return { title: path ? `Moved to ${path}` : 'Folder moved' }
}
