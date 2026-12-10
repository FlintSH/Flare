'use client'

import { type ComponentProps, useRef, useState } from 'react'

import { onDemand } from '@/components/shared/on-demand'
import {
  ProfilePicker,
  useUploadProfiles,
} from '@/components/upload-profiles/profile-picker'

import { usePermissions } from '@/hooks/use-permissions'
import { useTags } from '@/hooks/use-tags'

import { archiveProfileView } from './archive-form-state'

/** Fetched the first time Manage profiles is chosen. */
const ProfileManagerDialog = onDemand(() =>
  import('@/components/upload-profiles/profile-manager-dialog').then(
    (module) => module.ProfileManagerDialog
  )
)

/** The link the profile picker draws to Profile › Uploads. */
const MANAGE_LINK = 'a[href^="/dashboard/profile"]'

/**
 * Upload profile state for Create archive: the rows for `ProfileChip`, the
 * revision snapshot the server checks, and whether the chosen profile makes
 * the archive public. Archives start private with no profile.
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

/**
 * The upload profile for an archive's output. Its Manage profiles opens the
 * manager here instead of leaving for Profile; a click meant for a new tab
 * still follows the link.
 */
export function ArchiveProfile({
  onManage,
  ...picker
}: ComponentProps<typeof ProfilePicker> & {
  onManage: (from: HTMLElement) => void
}) {
  return (
    // react-doctor-disable-next-line react-doctor/click-events-have-key-events -- delegates clicks (including Enter activation) from the inner Manage profiles link
    <div
      onClickCapture={(event) => {
        const link =
          event.target instanceof Element
            ? event.target.closest<HTMLElement>(MANAGE_LINK)
            : null
        if (
          !link ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        )
          return
        event.preventDefault()
        onManage(link)
      }}
    >
      <ProfilePicker {...picker} />
    </div>
  )
}
