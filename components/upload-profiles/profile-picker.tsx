import { useQueryClient } from '@tanstack/react-query'

import { onDemand } from '@/components/shared/on-demand'

import { RefusedRequest } from '@/lib/client/request'
import type {
  UploadProfileOptions,
  UploadProfileView,
} from '@/lib/uploads/defaults'

import {
  accountKey,
  useAccountQuery,
  useSessionScope,
} from '@/hooks/use-account-query'
import { usePermissions } from '@/hooks/use-permissions'

export type ProfilesData = {
  profiles: (UploadProfileView & { effectiveRevision?: string })[]
  defaultProfileId: string | null
  accountOptions: UploadProfileOptions
  effective: Required<UploadProfileOptions>
  canShare: boolean
}

/** The account query that holds the signed-in person's upload profiles. */
export const UPLOAD_PROFILES = 'upload-profiles'

/** Fetched the first time Manage profiles is chosen. */
export const ProfileManagerDialog = onDemand(() =>
  import('./profile-manager-dialog').then(
    (module) => module.ProfileManagerDialog
  )
)

/** The upload profiles; a new `refreshKey` reads them again from scratch. */
export function useUploadProfiles(refreshKey = 0) {
  const { can } = usePermissions()
  const enabled = can('uploadProfiles.manage')
  const profiles = useAccountQuery<ProfilesData>(
    UPLOAD_PROFILES,
    '/api/upload-profiles',
    { key: [refreshKey], retry: false, enabled }
  )
  const failure = enabled ? profiles.error : null
  return {
    data: enabled ? (profiles.data ?? null) : null,
    error: !failure
      ? ''
      : failure instanceof RefusedRequest
        ? 'Couldn’t load upload profiles. Try again.'
        : failure.message,
  }
}

/**
 * Puts a profile that was just made into the list every page holds, in its
 * place by name, from the answer that made it: it can be chosen at once,
 * and stays listed if reading the list again fails.
 */
export function useListProfile() {
  const client = useQueryClient()
  const scope = useSessionScope()
  return (profile: UploadProfileView) => {
    client.setQueriesData<ProfilesData>(
      { queryKey: accountKey(UPLOAD_PROFILES, scope) },
      (data) =>
        !data || data.profiles.some(({ id }) => id === profile.id)
          ? data
          : {
              ...data,
              profiles: [...data.profiles, profile].sort((a, b) =>
                a.name.localeCompare(b.name)
              ),
            }
    )
  }
}
