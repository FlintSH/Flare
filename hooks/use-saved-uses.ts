'use client'

import {
  type ProfilesData,
  UPLOAD_PROFILES,
} from '@/components/upload-profiles/profile-picker'

import { useAccountQuery } from '@/hooks/use-account-query'
import { usePermissions } from '@/hooks/use-permissions'

/** The tag or the folder that saved upload settings may name. */
export type SavedReference =
  { tagId: string } | { folderId: string } | { folderIds: ReadonlySet<string> }

/** Saved upload settings, as far as the tags and the folder they name. */
type Saved = { tagIds?: readonly string[]; folderId?: string | null }

/** The upload profiles and the connections; null for a list that isn't known. */
export type SavedSettingsLists = {
  profiles: {
    defaultProfileId: string | null
    profiles: readonly { id: string; name: string; options: Saved }[]
  } | null
  connections:
    | readonly {
        name: string
        uploadOptions: Saved | null
        revokedAt: string | null
      }[]
    | null
}

const byName = (a: string, b: string) => a.localeCompare(b)

/**
 * The names of what saves `what` in its upload settings, which deleting it
 * rewrites: the Default first, then the other profiles, then the
 * connections with settings of their own. A revoked connection uploads
 * nothing, so it is not named.
 */
export function savedUses(lists: SavedSettingsLists, what: SavedReference) {
  const names = (saved: Saved | null) =>
    !!saved &&
    ('tagId' in what
      ? !!saved.tagIds?.includes(what.tagId)
      : 'folderIds' in what
        ? !!saved.folderId && what.folderIds.has(saved.folderId)
        : saved.folderId === what.folderId)
  const profiles =
    lists.profiles?.profiles.filter(({ options }) => names(options)) ?? []
  const defaultId = lists.profiles?.defaultProfileId
  return [
    ...(profiles.some(({ id }) => id === defaultId) ? ['the Default'] : []),
    ...profiles
      .filter(({ id }) => id !== defaultId)
      .map(({ name }) => name)
      .sort(byName),
    ...(lists.connections ?? [])
      .filter(
        ({ revokedAt, uploadOptions }) => !revokedAt && names(uploadOptions)
      )
      .map(({ name }) => name)
      .sort(byName),
  ]
}

/** "Used by the Default and ShareX.": two names, then how many more. */
export function usedByLine(names: readonly string[]) {
  if (!names.length) return null
  const rest = names.length - 2
  const shown = names.slice(0, 2)
  return `Used by ${rest > 0 ? `${shown.join(', ')} and ${rest} more` : shown.join(' and ')}.`
}

/**
 * What uses a tag or a folder in its saved upload settings, as one line for
 * the dialog that deletes it. Null when nothing does, and until the lists
 * the role can read have answered: nothing waits for it. A role that can
 * read neither list is told nothing, and neither list is asked for. `null`
 * asks for nothing.
 */
export function useUsedBy(what: SavedReference | null) {
  const { can } = usePermissions()
  const readsProfiles = !!what && can('uploadProfiles.manage')
  const readsConnections = !!what && can('tokens.manage')
  // The lists Profile › Uploads and Profile › Integrations hold, under the
  // same keys, so what those pages loaded shows at once.
  const profiles = useAccountQuery<ProfilesData>(
    UPLOAD_PROFILES,
    '/api/upload-profiles',
    { key: [0], retry: false, enabled: readsProfiles }
  )
  const connections = useAccountQuery<{
    tokens: NonNullable<SavedSettingsLists['connections']>
  }>('integrations', '/api/integrations', {
    retry: false,
    enabled: readsConnections,
  })
  if (!what) return null
  // One line, said once: not a part of it now and the rest later.
  if (
    (readsProfiles && profiles.isPending) ||
    (readsConnections && connections.isPending)
  )
    return null
  return usedByLine(
    savedUses(
      {
        profiles: (readsProfiles && profiles.data) || null,
        connections: (readsConnections && connections.data?.tokens) || null,
      },
      what
    )
  )
}
