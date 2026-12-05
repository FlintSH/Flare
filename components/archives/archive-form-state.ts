import { RefusedRequest } from '@/lib/client/request'

import type { ArchiveProfileSnapshot } from './archive-utils'

/** The selected upload profile has loaded the revision a request sends. */
export function archiveProfileReady(
  profileId: string | null,
  snapshot: ArchiveProfileSnapshot | null
) {
  return (
    !profileId || (snapshot?.id === profileId && !!snapshot.effectiveRevision)
  )
}

/** A chosen folder can't be used until the list confirms it still exists. */
export function archiveDestinationUnavailable(
  folderId: string | null,
  folders: { loading: boolean; error: unknown; items: { id: string }[] },
  canUseFolders = true
) {
  return (
    !!folderId &&
    (!canUseFolders ||
      folders.loading ||
      !!folders.error ||
      !folders.items.some((folder) => folder.id === folderId))
  )
}

/** A 409 with a profile means the profile changed since it was shown. */
export function isStaleArchiveProfile(
  profileId: string | null,
  cause: unknown
) {
  return !!profileId && cause instanceof RefusedRequest && cause.status === 409
}
