import { useRef, useState } from 'react'

import { onDemand } from '@/components/shared/on-demand'
import { useUploadProfiles } from '@/components/upload-profiles/profile-picker'

import { usePermissions } from '@/hooks/use-permissions'
import { useTags } from '@/hooks/use-tags'

import { archiveProfileView } from './archive-form-state'

/** Fetched the first time Manage profiles is chosen. */
const ProfileManagerDialog = onDemand(() =>
  import('@/components/upload-profiles/profile-manager-dialog').then(
    (module) => module.ProfileManagerDialog
  )
)

/**
 * Upload profile state for an archive form: the rows for `ProfileChip`, the
 * revision snapshot the server checks, and whether the chosen profile makes
 * the output public. Both forms start private with no profile.
 */
export function useArchiveProfile(
  profileId: string | null,
  refreshKey: number
) {
  const { can } = usePermissions()
  const canManage = can('uploadProfiles.manage')
  const { data, error } = useUploadProfiles(refreshKey)
  const { tags } = useTags()
  return archiveProfileView({
    canManage,
    profileId,
    data,
    error,
    tagName: (id) => tags.find((tag) => tag.id === id)?.name,
  })
}

/**
 * The upload profile manager over an archive dialog, so the form under it
 * keeps what was filled in.
 *
 * Render `dialog` outside the archive's `<form>`: React hands a submit in
 * the manager to every form above it in the tree, portal or not.
 */
export function useProfileManager() {
  const [managing, setManaging] = useState(false)
  // What opened it, which takes the focus back.
  const opener = useRef<HTMLElement | null>(null)
  return {
    manage: (from: HTMLElement | null) => {
      opener.current = from
      ProfileManagerDialog.show(() => setManaging(true))
    },
    dialog: managing ? (
      <ProfileManagerDialog
        open
        onOpenChange={setManaging}
        returnFocus={opener}
      />
    ) : null,
  }
}
