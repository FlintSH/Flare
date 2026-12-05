'use client'

import { useMemo, useState } from 'react'

import { filePasswordHint } from '@/lib/files/password-policy'
import { EXPIRY_EFFECTS, allows } from '@/lib/permissions/actions'
import {
  type ExpiryAction,
  NO_CHOICES,
  type UploadChoices,
  effectiveUpload,
  expiryProblem,
  uploadOptionsFor,
} from '@/lib/uploads/choices'
import type { SavedUploadSettings } from '@/lib/uploads/saved-settings'
import {
  UPLOAD_DEFAULTS,
  type UploadProfileOptions,
} from '@/lib/uploads/schema'

import { useFolders } from '@/hooks/use-folders'
import { usePermissions } from '@/hooks/use-permissions'
import { useTags } from '@/hooks/use-tags'

import { useUploadProfiles } from '../upload-profiles/profile-picker'

type ProfileData = ReturnType<typeof useUploadProfiles>['data']

/** The options the chosen profile (or none, or the default) starts from. */
function profileOptions(
  profileId: string | null | undefined,
  data: ProfileData,
  savedEffective: Required<UploadProfileOptions>,
  account: Required<UploadProfileOptions>
): Required<UploadProfileOptions> {
  if (profileId === undefined) return data?.effective ?? savedEffective
  if (profileId === null) return account
  // A named profile can only be picked from the loaded list.
  const profile = data?.profiles.find(({ id }) => id === profileId)
  return { ...account, ...profile?.options }
}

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

/**
 * The options for one upload or paste: what is picked, what that comes to
 * with the saved settings, and why sending would fail, if it would.
 */
export function useUploadOptions(
  saved: SavedUploadSettings,
  /** A folder a link to Upload names, with its name when the page knows it. */
  initialFolder: { id: string; name?: string } | null = null
) {
  const { user, can } = usePermissions()
  const canShare = allows(user, 'shareFiles')
  // Until the session loads, keep a requested folder: the server refuses it
  // to roles that can't file uploads into folders.
  const canChooseFolder = !user || allows(user, 'fileIntoFolder')
  const canTag = can('tags.manage')
  const canChooseProfile = can('uploadProfiles.manage')
  const canAct = (action: ExpiryAction) =>
    allows(user, EXPIRY_EFFECTS[action as keyof typeof EXPIRY_EFFECTS])
  const initialFolderId = initialFolder?.id ?? null
  const linkedFolderId = canChooseFolder ? initialFolderId : null
  const [choices, setChoices] = useState<UploadChoices>(() => ({
    ...NO_CHOICES,
    folderId: linkedFolderId,
  }))
  // A link to Upload can name a folder; follow it when it changes, in the
  // same render.
  const followKey = JSON.stringify([initialFolderId, canChooseFolder])
  const [followed, setFollowed] = useState(followKey)
  if (followed !== followKey) {
    setFollowed(followKey)
    setChoices((current) => ({ ...current, folderId: linkedFolderId }))
  }

  const profiles = useUploadProfiles()
  const folders = useFolders()
  const tags = useTags()

  // The account's own settings come with the page, so "No profile" is
  // right before the profile list loads, and if it never does.
  const account = useMemo(
    (): Required<UploadProfileOptions> =>
      profiles.data
        ? { ...UPLOAD_DEFAULTS, ...profiles.data.accountOptions }
        : saved.account,
    [profiles.data, saved.account]
  )
  const base = useMemo(
    () =>
      profileOptions(
        choices.profileId,
        profiles.data,
        saved.effective,
        account
      ),
    [choices.profileId, profiles.data, saved.effective, account]
  )

  const effective = effectiveUpload(base, choices, canShare)
  const unpicked = effectiveUpload(base, NO_CHOICES, canShare)
  const folder = folders.folders.find(({ id }) => id === choices.folderId)
  const folderMissing = !!choices.folderId && !folder && !folders.loading
  // A password guards a public link; a private file needs none.
  const password = effective.visibility === 'PUBLIC' ? choices.password : ''
  const passwordProblem = password ? filePasswordHint(password) : null

  /** Why sending would fail, in words the person can act on. */
  const problem = sendProblem({
    passwordProblem,
    folderMissing,
    foldersFailed: !!folders.error,
    untaggable: !!effective.tagIds.length && !canTag,
    canChooseProfile,
    expiry: () => expiryProblem(effective, canAct),
  })

  return {
    choices,
    setChoices,
    /** Fields that reset after a paste; the rest stay for the next one. */
    clearPassword: () =>
      setChoices((current) => ({ ...current, password: '' })),
    effective,
    /** The same settings with nothing picked here. */
    unpicked,
    /** The account's settings without a profile. */
    account,
    /** Whether the upload will need a password: only public links do. */
    passwordSet: !!password,
    options: uploadOptionsFor({ ...choices, password }),
    problem,
    passwordProblem,
    /** Still finding out whether the chosen folder exists. */
    pending: !!choices.folderId && folders.loading,
    can: {
      act: canAct,
      share: canShare,
      chooseFolder: canChooseFolder,
      tag: canTag,
      chooseProfile: canChooseProfile,
      /** Save a choice as the account's own default. */
      saveDefaults: can('profile.update'),
    },
    saved,
    initialFolder: initialFolder?.name
      ? { id: initialFolder.id, name: initialFolder.name }
      : null,
    profiles,
    folders: { ...folders, selected: folder, missing: folderMissing },
    tags,
  }
}

export type UploadOptionsState = ReturnType<typeof useUploadOptions>
