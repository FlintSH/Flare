import type { ProfilesData } from '@/components/upload-profiles/profile-picker'
import type { ProfileRow } from '@/components/upload/option-chips'

import { RefusedRequest } from '@/lib/client/request'
import type { FolderView } from '@/lib/folders/constants'
import { uploadSettingsParts } from '@/lib/uploads/choices'
import { UPLOAD_DEFAULTS } from '@/lib/uploads/defaults'

import type { ArchiveProfileSnapshot } from './archive-utils'

/** The Private menu choice, for output without a profile. */
export const ARCHIVE_PRIVATE_VALUE = 'none'

/** The chosen folder, which can't be used until the list confirms it exists. */
export function archiveDestinationView(
  folderId: string | null,
  {
    folders,
    loading,
    error,
  }: { folders: FolderView[]; loading: boolean; error: unknown }
) {
  const selected = folders.find((folder) => folder.id === folderId)
  const missing = !!folderId && !loading && !error && !selected
  return {
    folderId,
    unavailable: !!folderId && (loading || !!error || !selected),
    missing,
    label: !folderId
      ? 'Unfiled'
      : selected
        ? selected.name
        : missing || error
          ? 'Folder unavailable'
          : 'Loading folder…',
  }
}

/** A 409 with a profile means the profile changed since it was shown. */
export function isStaleArchiveProfile(
  profileId: string | null,
  cause: unknown
) {
  return !!profileId && cause instanceof RefusedRequest && cause.status === 409
}

/**
 * The parts of a profile that apply to an archive: visibility, expiry and
 * tags. The destination folder comes from the dialog's own Folder control.
 */
export function archiveProfileParts(
  profile: ProfilesData['profiles'][number],
  data: Pick<ProfilesData, 'accountOptions' | 'canShare'>,
  tagName?: (id: string) => string | undefined
) {
  const effective = {
    ...UPLOAD_DEFAULTS,
    ...data.accountOptions,
    ...profile.options,
    folderId: null,
  }
  const [visibility, expires, , ...tags] = uploadSettingsParts(effective, {
    canShare: data.canShare,
    tagName,
  })
  return [visibility, expires, ...tags]
}

/** Derived ProfileChip rows, snapshot and visibility state for an archive. */
export function archiveProfileView({
  canManage,
  profileId,
  data,
  error,
  tagName,
}: {
  canManage: boolean
  profileId: string | null
  data: ProfilesData | null
  error: string
  tagName: (id: string) => string | undefined
}) {
  const selectedId = canManage ? profileId : null
  const selected = selectedId
    ? data?.profiles.find((entry) => entry.id === selectedId)
    : undefined
  const canShare = data?.canShare === true
  const snapshot: ArchiveProfileSnapshot | null =
    selected?.effectiveRevision && typeof data?.canShare === 'boolean'
      ? {
          id: selected.id,
          revision: selected.updatedAt,
          effectiveRevision: selected.effectiveRevision,
        }
      : null
  const effectiveVisibility = selected
    ? ({
        ...UPLOAD_DEFAULTS,
        ...data?.accountOptions,
        ...selected.options,
      }.visibility ?? UPLOAD_DEFAULTS.visibility)
    : 'PRIVATE'
  const rows: ProfileRow[] = [
    {
      value: ARCHIVE_PRIVATE_VALUE,
      name: 'Private',
      summary: ['Private', 'Never expires'],
    },
    ...(data?.profiles.map((entry) => ({
      value: entry.id,
      name: entry.name,
      summary: archiveProfileParts(entry, data, tagName),
    })) ?? []),
  ]
  const chipValue = !selectedId
    ? 'Private'
    : selected
      ? selected.name
      : data
        ? 'Profile unavailable'
        : 'Loading…'
  return {
    canManage,
    data,
    error,
    selectedId,
    snapshot,
    ready: !selectedId || !!snapshot,
    missing: !!selectedId && !!data && !selected && !error,
    makesPublic:
      !!selectedId &&
      !!selected &&
      canShare &&
      effectiveVisibility === 'PUBLIC',
    rows,
    chipValue,
  }
}
