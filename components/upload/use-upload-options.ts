'use client'

import { useMemo, useState } from 'react'

import { DEFAULT_PROFILE_NAME } from '@/lib/client/upload-settings'
import { filePasswordHint } from '@/lib/files/password-policy'
import { EXPIRY_EFFECTS, allows } from '@/lib/permissions/actions'
import {
  type EffectiveUploadSettings,
  type ExpiryAction,
  NO_CHOICES,
  type UploadChoices,
  accountSettings,
  effectiveUpload,
  expiryProblem,
  uploadOptionsFor,
} from '@/lib/uploads/choices'
import type { SavedUploadSettings } from '@/lib/uploads/saved-settings'

import { useFolders } from '@/hooks/use-folders'
import { usePermissions } from '@/hooks/use-permissions'
import { useTags } from '@/hooks/use-tags'

import { useUploadProfiles } from '../upload-profiles/profile-picker'

/** What the role may choose about uploads, for the chips that offer it. */
export function useUploadAbilities() {
  const { user, can } = usePermissions()
  return {
    act: (action: ExpiryAction) =>
      allows(user, EXPIRY_EFFECTS[action as keyof typeof EXPIRY_EFFECTS]),
    share: allows(user, 'shareFiles'),
    // Until the session loads, keep a requested folder: the server refuses
    // it to roles that can't file uploads into folders.
    chooseFolder: !user || allows(user, 'fileIntoFolder'),
    tag: can('tags.manage'),
    chooseProfile: can('uploadProfiles.manage'),
    /** Save a choice as the account's own default. */
    saveDefaults: can('profile.update'),
  }
}

export type UploadAbilities = ReturnType<typeof useUploadAbilities>

/** Why sending would fail, in words the person can act on, if it would. */
function sendProblem({
  passwordProblem,
  folderMissing,
  foldersFailed,
  untaggable,
  canChooseProfile,
  expiry,
}: {
  passwordProblem: string | null
  folderMissing: boolean
  foldersFailed: boolean
  untaggable: boolean
  canChooseProfile: boolean
  expiry: () => ReturnType<typeof expiryProblem>
}) {
  if (passwordProblem) return 'Check the password.'
  if (folderMissing)
    return foldersFailed
      ? 'Folders could not be loaded. Refresh the page and try again.'
      : 'That folder is no longer available. Choose another.'
  if (untaggable)
    return canChooseProfile
      ? 'Your upload profile adds tags, which your role can’t apply. Choose another profile.'
      : 'Your default upload profile adds tags, which your role can’t apply. Ask an administrator to change your role or default profile.'
  return expiry()
}

type ProfilesData = NonNullable<ReturnType<typeof useUploadProfiles>['data']>
type FolderList = Pick<
  ReturnType<typeof useFolders>,
  'folders' | 'loading' | 'error'
>

/**
 * What is picked, starting in the folder a link to Upload names and
 * following that link when it changes.
 */
function usePicks(initialFolderId: string | null, canChooseFolder: boolean) {
  const linkedFolderId = canChooseFolder ? initialFolderId : null
  const [picks, setChoices] = useState<UploadChoices>(() => ({
    ...NO_CHOICES,
    ...(linkedFolderId && { folderId: linkedFolderId }),
  }))
  // Followed in the same render.
  const followKey = JSON.stringify([initialFolderId, canChooseFolder])
  const [followed, setFollowed] = useState(followKey)
  if (followed !== followKey) {
    setFollowed(followKey)
    setChoices((current) => ({
      ...current,
      folderId: linkedFolderId ?? undefined,
    }))
  }
  return [picks, setChoices] as const
}

/**
 * Whether a picked profile has been deleted since, in Manage profiles or
 * another tab: a named profile can only be picked from the list.
 */
function profileGone(
  data: ProfilesData | null | undefined,
  profileId: unknown
) {
  return (
    typeof profileId === 'string' &&
    !!data &&
    !data.profiles.some(({ id }) => id === profileId)
  )
}

/**
 * The profile the choices are made over, once the list has loaded: the one
 * picked, else the default; without either, none.
 */
function profileInEffect(
  data: ProfilesData | null | undefined,
  profileId: string | null | undefined
) {
  if (!data) return null
  const id = profileId === undefined ? data.defaultProfileId : profileId
  return (id && data.profiles.find((profile) => profile.id === id)) || null
}

/** The Profile menu's first row: follow the Default, no profile chosen. */
export const FOLLOW_DEFAULT = 'default'

/**
 * The Profile menu on Upload and Paste: the Default first, which is what
 * applies with nothing chosen, then the other profiles by name. The default
 * profile is the Default, so it has no row of its own.
 */
export function profileMenu({
  choice,
  data,
  unavailable,
  savedDefaultId,
}: {
  /** The profile chosen: undefined for the Default, null for none at all. */
  choice: string | null | undefined
  data: Pick<ProfilesData, 'profiles' | 'defaultProfileId'> | null | undefined
  /** The profile list failed to load. */
  unavailable: boolean
  /** The default profile as the page knew it, until the list loads. */
  savedDefaultId: string | null
}) {
  const defaultId = data ? data.defaultProfileId : savedDefaultId
  const others = (data?.profiles ?? []).filter(({ id }) => id !== defaultId)
  const chosen =
    choice && choice !== defaultId
      ? others.find(({ id }) => id === choice)
      : undefined
  // The account's settings alone can still be asked for, though no row
  // does: then no row is ticked.
  const none = choice === null
  return {
    others,
    /** The row ticked: a profile's id, the Default's, or neither. */
    value: chosen?.id ?? (none ? '' : FOLLOW_DEFAULT),
    /** What the chip says is in effect. */
    chipValue:
      unavailable && !data
        ? 'Profiles unavailable'
        : (chosen?.name ?? (none ? 'No profile' : DEFAULT_PROFILE_NAME)),
  }
}

/**
 * Settings without a folder that is gone, as uploads ignore it. Left as
 * they are until the folder list says so.
 */
export function withoutMissingFolder(
  settings: EffectiveUploadSettings,
  list: FolderList
): EffectiveUploadSettings {
  const gone =
    !!settings.folderId &&
    !list.loading &&
    !list.error &&
    !list.folders.some(({ id }) => id === settings.folderId)
  return gone ? { ...settings, folderId: null } : settings
}

/**
 * The folder in effect, and whether it is known to be gone. A saved folder
 * the list can't vouch for, because the list failed to load, is neither:
 * uploads go ahead and the server files them, ignoring a folder that is
 * gone. One picked here is named by the request, so it has to be known.
 */
function folderInEffect(
  folderId: string | null,
  picked: boolean,
  list: FolderList
) {
  const selected = list.folders.find(({ id }) => id === folderId)
  const unchecked = !!folderId && !selected && !!list.error && !picked
  return {
    selected,
    missing: !!folderId && !selected && !list.loading && !unchecked,
    /** Still finding out whether the folder exists. */
    pending: !!folderId && list.loading,
    unchecked,
  }
}

/**
 * The options for one upload or paste: what is picked, what that comes to
 * with the saved settings, and why sending would fail, if it would.
 */
export function useUploadOptions(
  saved: SavedUploadSettings,
  /** A folder a link to Upload names, with its name when the page knows it. */
  initialFolder: { id: string; name?: string } | null = null
) {
  const can = useUploadAbilities()
  const [picks, setChoices] = usePicks(
    initialFolder?.id ?? null,
    can.chooseFolder
  )
  const profiles = useUploadProfiles()
  const folders = useFolders()
  const tags = useTags()
  const data = profiles.data

  const gone = profileGone(data, picks.profileId)
  const choices = useMemo(
    () => (gone ? { ...picks, profileId: undefined } : picks),
    [picks, gone]
  )
  // The account's own settings come with the page, so they are right
  // before the profile list loads, and if it never does.
  const account = useMemo(
    (): EffectiveUploadSettings =>
      data ? accountSettings(data) : saved.account,
    [data, saved.account]
  )
  const profile = profileInEffect(data, choices.profileId)
  const defaultProfile = profileInEffect(data, undefined)
  const folderList = useMemo(
    () => ({
      folders: folders.folders,
      loading: folders.loading,
      error: folders.error,
    }),
    [folders.folders, folders.loading, folders.error]
  )
  // What the Default comes to: the default profile's settings over the
  // account's. Before the list loads, the page knows.
  const defaultSettings = useMemo(
    () =>
      withoutMissingFolder(
        data ? { ...account, ...defaultProfile?.options } : saved.effective,
        folderList
      ),
    [data, account, defaultProfile, saved.effective, folderList]
  )
  // What the choices sit over: the profile's settings over the account's.
  const base = useMemo(
    () =>
      choices.profileId === undefined
        ? defaultSettings
        : withoutMissingFolder({ ...account, ...profile?.options }, folderList),
    [choices.profileId, defaultSettings, account, profile, folderList]
  )

  const settled = effectiveUpload(base, choices, can.share)
  const folder = folderInEffect(
    settled.folderId,
    settled.picked.folder,
    folders
  )
  const effective = folder.unchecked
    ? { ...settled, folderUnchecked: true }
    : settled
  // A password guards a public link; a private file needs none.
  const password = effective.visibility === 'PUBLIC' ? choices.password : ''
  const passwordProblem = password ? filePasswordHint(password) : null

  return {
    choices,
    setChoices,
    /** Fields that reset after a paste; the rest stay for the next one. */
    clearPassword: () =>
      setChoices((current) => ({ ...current, password: '' })),
    effective,
    /** The same settings with nothing picked here. */
    unpicked: effectiveUpload(base, NO_CHOICES, can.share),
    /** The account's settings without a profile. */
    account,
    /** What the Default comes to: what applies with no profile chosen. */
    defaultSettings,
    /** The profile the choices are made over, once the list has loaded. */
    profile,
    /** Whether the upload will need a password: only public links do. */
    passwordSet: !!password,
    options: uploadOptionsFor({ ...choices, password }),
    /** Why sending would fail, in words the person can act on. */
    problem: sendProblem({
      passwordProblem,
      folderMissing: folder.missing,
      foldersFailed: !!folders.error,
      untaggable: !!effective.tagIds.length && !can.tag,
      canChooseProfile: can.chooseProfile,
      expiry: () => expiryProblem(effective, can.act),
    }),
    passwordProblem,
    /** Still finding out whether the chosen folder exists. */
    pending: folder.pending,
    can,
    saved,
    initialFolder: namedFolder(initialFolder),
    profiles,
    folders: {
      ...folders,
      selected: folder.selected,
      missing: folder.missing,
      /** A saved folder the failed list couldn't name: uploads go ahead. */
      unchecked: folder.unchecked,
    },
    tags,
  }
}

/** The linked folder, when the page knows its name. */
function namedFolder(folder: { id: string; name?: string } | null) {
  return folder?.name ? { id: folder.id, name: folder.name } : null
}

export type UploadOptionsState = ReturnType<typeof useUploadOptions>
