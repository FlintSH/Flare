import { apiRequest } from '@/lib/client/request'
import type { FolderView } from '@/lib/folders/schema'
import { ENSURE_FOLDERS_MAX_PATHS } from '@/lib/folders/schema'

export interface ResolvedFolderRef {
  readonly id: string
  readonly name: string
}

/**
 * Ensures every relative folder path in `paths` exists beneath `parentId`,
 * batching up to {@link ENSURE_FOLDERS_MAX_PATHS} paths per request so huge
 * nested folder drops resolve cleanly in minimal round-trips.
 */
export async function ensureDroppedFolders(
  parentId: string | null,
  paths: readonly string[][]
): Promise<Map<string, ResolvedFolderRef>> {
  const resolved = new Map<string, ResolvedFolderRef>()
  if (!paths.length) return resolved

  for (let i = 0; i < paths.length; i += ENSURE_FOLDERS_MAX_PATHS) {
    const chunk = paths.slice(i, i + ENSURE_FOLDERS_MAX_PATHS)
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- chunks are ordered shallowest-first so parent folders resolve before deeper subtrees
    const data = await apiRequest<{ folders: Record<string, FolderView> }>(
      '/api/folders/ensure',
      {
        method: 'POST',
        body: { parentId, paths: chunk },
        fallback: 'Could not create the dropped folders.',
      }
    )
    for (const [key, folder] of Object.entries(data.folders)) {
      resolved.set(key, { id: folder.id, name: folder.name })
    }
  }

  return resolved
}
