/**
 * Saving upload settings from the browser: a profile, and the Default, which
 * is the account's default profile.
 */
import { apiRequest } from '@/lib/client/request'
import type { UploadSettingsOptions } from '@/lib/uploads/choices'
import type { UploadProfileView } from '@/lib/uploads/defaults'

const SAVE_FAILED = 'Couldn’t save your changes.'

/** The profile made to hold the Default when the account has none. */
export const DEFAULT_PROFILE_NAME = 'Default'

/** The Default's row in a list or menu of profiles, which is no profile's id. */
export const DEFAULT_ROW = 'default'

/** What the Default is for. */
export const DEFAULT_USE =
  'Uploads, pastes and tools without their own settings use it.'

/** What the upload profiles' list says is saved, as far as saving needs. */
export type SavedProfiles = {
  profiles: readonly UploadProfileView[]
  defaultProfileId: string | null
}

type NewProfile = {
  name: string
  options: UploadSettingsOptions
  makeDefault?: boolean
}

const postProfile = (input: NewProfile) =>
  apiRequest<UploadProfileView>('/api/upload-profiles', {
    body: {
      name: input.name,
      options: input.options,
      ...(input.makeDefault && { makeDefault: true }),
    },
    fallback: SAVE_FAILED,
  })

/**
 * Whether a name is the Default's. Only the Default goes by it, so no other
 * profile can be given it from here and be taken for the first row.
 */
export function isDefaultName(name: string) {
  return name.trim().toLowerCase() === DEFAULT_PROFILE_NAME.toLowerCase()
}

/** Said when a profile is named like the Default. */
export const DEFAULT_NAME_TAKEN = 'The Default already has that name.'

/**
 * Makes a profile. With `makeDefault` it becomes the account's default in
 * the same request, so a refusal leaves neither behind.
 */
export async function createUploadProfile(input: NewProfile) {
  if (isDefaultName(input.name)) throw new Error(DEFAULT_NAME_TAKEN)
  return postProfile(input)
}

/**
 * Saves a profile's settings, its name when one is given, and optionally
 * whether it is the account's default in the same transaction. Refused (409)
 * when the profile changed since `profile` was read.
 */
export function saveUploadProfile(
  profile: Pick<UploadProfileView, 'id' | 'name' | 'updatedAt'>,
  options: UploadSettingsOptions,
  name = profile.name,
  makeDefault?: boolean
) {
  return apiRequest<UploadProfileView>(
    `/api/upload-profiles/${encodeURIComponent(profile.id)}`,
    {
      method: 'PUT',
      body: {
        name,
        options,
        revision: profile.updatedAt,
        ...(makeDefault !== undefined && { makeDefault }),
      },
      fallback: SAVE_FAILED,
    }
  )
}

/** Deletes a profile. The default is cleared with it when it was that. */
export function deleteUploadProfile(id: string) {
  return apiRequest(`/api/upload-profiles/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    fallback: SAVE_FAILED,
  })
}

type SavedDefault = {
  profile: UploadProfileView
  undo: () => Promise<unknown>
}

/**
 * Saves `options` as the Default: into the account's default profile, or,
 * when it has none, into a profile named "Default" that becomes the default
 * (made now, unless one of that name is already there). Answers the profile
 * and `undo`, which puts back what was saved before.
 */
export async function saveDefaultUploadSettings(
  saved: SavedProfiles,
  options: UploadSettingsOptions
): Promise<SavedDefault> {
  const current =
    saved.profiles.find(({ id }) => id === saved.defaultProfileId) ?? null
  if (current) {
    const profile = await saveUploadProfile(current, options)
    return {
      profile,
      undo: () => saveUploadProfile(profile, current.options),
    }
  }
  const named = saved.profiles.find(({ name }) => name === DEFAULT_PROFILE_NAME)
  if (!named) {
    const profile = await postProfile({
      name: DEFAULT_PROFILE_NAME,
      options,
      makeDefault: true,
    })
    return {
      profile,
      undo: () => deleteUploadProfile(profile.id),
    }
  }
  const profile = await saveUploadProfile(named, options, named.name, true)
  return {
    profile,
    undo: () => saveUploadProfile(profile, named.options, named.name, false),
  }
}
