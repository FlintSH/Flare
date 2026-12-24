import { useEffect } from 'react'

import { useQueryClient } from '@tanstack/react-query'

import { PermissionGate } from '@/components/roles/permission-gate'
import { onDemand } from '@/components/shared/on-demand'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

import { RefusedRequest } from '@/lib/client/request'
import Link from '@/lib/router/link'
import {
  UPLOAD_DEFAULTS,
  type UploadProfileOptions,
  type UploadProfileView,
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

const FIXED_PRIVATE =
  'Private · no expiry · original filenames. No upload profile or account defaults are applied.'

type ProfileEntry = ProfilesData['profiles'][number]

function effectiveOptions(
  selectedId: string | null,
  data: ProfilesData | null,
  profile: ProfileEntry | undefined
) {
  return !selectedId
    ? { ...UPLOAD_DEFAULTS, visibility: 'PRIVATE' as const }
    : { ...UPLOAD_DEFAULTS, ...data?.accountOptions, ...profile?.options }
}

function describeExpiry(effective: ReturnType<typeof effectiveOptions>) {
  if (effective.expiration === 'DISABLED') return 'no expiry'
  const span = {
    HOUR: '1 hour',
    DAY: '1 day',
    WEEK: '1 week',
    MONTH: '1 month',
  }[effective.expiration]
  return `${span}, then ${effective.expiryAction === 'SET_PRIVATE' ? 'private' : 'deleted'}`
}

/** The one-line summary under the picker. */
function describeProfile({
  selectedId,
  profile,
  data,
  error,
  canShare,
}: {
  selectedId: string | null
  profile: ProfileEntry | undefined
  data: ProfilesData | null
  error: string
  canShare: boolean
}) {
  if (!selectedId) return FIXED_PRIVATE
  if (error) return error
  if (!profile)
    return data
      ? 'Profile unavailable. Choose another or use private output.'
      : 'Loading the selected upload profile…'
  const effective = effectiveOptions(selectedId, data, profile)
  const tagCount = effective.tagIds?.length || 0
  return `${!canShare || effective.visibility === 'PRIVATE' ? 'Private' : 'Public'} · ${describeExpiry(effective)} · ${effective.randomizeFileUrls ? 'Random filenames' : 'Original filenames'}. ${tagCount} ${effective.tagIds?.length === 1 ? 'tag' : 'tags'} · ${effective.shareStyle} share page.`
}

/**
 * The upload profile for an archive's output. Archives start private with no
 * profile, so the account's default profile only applies when chosen.
 * (Upload and Paste choose a profile from their options row instead.)
 */
export function ProfilePicker({
  value,
  onChange,
  disabled = false,
  refreshKey = 0,
  onSnapshotChange,
}: {
  value: string | null
  onChange: (value: string | null) => void
  disabled?: boolean
  refreshKey?: number
  onSnapshotChange?: (
    snapshot: {
      id: string
      revision: string
      effectiveRevision: string
    } | null
  ) => void
}) {
  const { user, can } = usePermissions()
  const canManageProfiles = can('uploadProfiles.manage')
  const { data, error } = useUploadProfiles(refreshKey)
  useEffect(() => {
    if (user && !canManageProfiles && value !== null) onChange(null)
  }, [user, canManageProfiles, value, onChange])
  // Summaries and their revision must use the same authority snapshot.
  const canShare = data?.canShare === true
  const selectedId = value
  const profile = data?.profiles.find((entry) => entry.id === selectedId)
  useEffect(() => {
    // react-doctor-disable-next-line react-doctor/no-pass-data-to-parent, react-doctor/no-pass-live-state-to-parent, react-doctor/no-prop-callback-in-effect -- the archive forms own the request and only need the snapshot this picker already loads; lifting the query means changing both forms
    onSnapshotChange?.(
      profile?.effectiveRevision && typeof data?.canShare === 'boolean'
        ? {
            id: profile.id,
            revision: profile.updatedAt,
            effectiveRevision: profile.effectiveRevision,
          }
        : null
    )
  }, [profile, data?.canShare, onSnapshotChange])
  const effective = effectiveOptions(selectedId, data, profile)
  const summary = describeProfile({
    selectedId,
    profile,
    data,
    error,
    canShare,
  })
  if (!canManageProfiles)
    return (
      <p
        aria-live="polite"
        className="text-pretty text-xs leading-relaxed text-muted-foreground"
      >
        {FIXED_PRIVATE}
      </p>
    )
  return (
    <div className="space-y-2">
      {/* One height with or without the link, so a field beside the picker
          lines up with it. */}
      <div className="flex min-h-5 items-center justify-between gap-3">
        <Label htmlFor="upload-profile">Upload profile</Label>
        <PermissionGate permission="uploadProfiles.manage">
          <Link
            href="/dashboard/profile?section=uploads"
            className="rounded-sm text-sm text-muted-foreground underline underline-offset-4 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          >
            Manage profiles
          </Link>
        </PermissionGate>
      </div>
      <Select
        value={value || 'none'}
        onValueChange={(next) => onChange(next === 'none' ? null : next)}
        disabled={disabled}
      >
        <SelectTrigger id="upload-profile">
          <SelectValue placeholder="Private (no profile)" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="none">Private (no profile)</SelectItem>
          {data?.profiles.map((entry) => (
            <SelectItem key={entry.id} value={entry.id}>
              {entry.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {data && !canShare && (
        <p className="text-xs text-muted-foreground">
          Your role can’t share files, so uploads are private.
        </p>
      )}
      <p
        aria-live="polite"
        className="text-pretty text-xs leading-relaxed text-muted-foreground"
      >
        {summary}
      </p>
      {selectedId &&
        profile &&
        canShare &&
        effective.visibility === 'PUBLIC' && (
          <p className="rounded-lg border border-warning/30 bg-warning/5 p-3 text-xs leading-relaxed text-foreground">
            This profile makes the output public. Anyone with the link can read
            the selected content, even from private files.
          </p>
        )}
      {error && !selectedId && (
        <p className="text-xs text-muted-foreground">
          {error} Private output is still available.
        </p>
      )}
    </div>
  )
}
