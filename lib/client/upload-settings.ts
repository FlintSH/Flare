/**
 * Saving upload settings from the browser: a profile, and the Default, which
 * is the account's default profile.
 */
import { defaultsWritten } from '@/lib/client/profile'
import { apiRequest } from '@/lib/client/request'
import type { UploadSettingsOptions } from '@/lib/uploads/choices'
import type { UploadProfileView } from '@/lib/uploads/schema'

const SAVE_FAILED = 'Could not save your changes.'

/** The profile made to hold the Default when the account has none. */
export const DEFAULT_PROFILE_NAME = 'Default'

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

const putDefaultProfile = (profileId: string | null) =>
  apiRequest('/api/upload-profiles/default', {
    method: 'PUT',
    body: { profileId },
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
  if (input.makeDefault) defaultsWritten.profile += 1
  return postProfile(input)
}

/**
 * Saves a profile's settings, and its name when one is given. Refused (409)
 * when the profile changed since `profile` was read.
 */
export function saveUploadProfile(
  profile: Pick<UploadProfileView, 'id' | 'name' | 'updatedAt'>,
  options: UploadSettingsOptions,
  name = profile.name
) {
  return apiRequest<UploadProfileView>(
    `/api/upload-profiles/${encodeURIComponent(profile.id)}`,
    {
      method: 'PUT',
      body: { name, options, revision: profile.updatedAt },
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
 *
 * Counted as one write to the default, as it starts: read
 * `defaultsWritten.profile` right after calling, before the answer, to tell
 * later whether another write started since.
 */
export function saveDefaultUploadSettings(
  saved: SavedProfiles,
  options: UploadSettingsOptions
): Promise<SavedDefault> {
  defaultsWritten.profile += 1
  return writeDefault(saved, options)
}

async function writeDefault(
  saved: SavedProfiles,
  options: UploadSettingsOptions
): Promise<SavedDefault> {
  const current =
    saved.profiles.find(({ id }) => id === saved.defaultProfileId) ?? null
  if (current) {
    const profile = await saveUploadProfile(current, options)
    return {
      profile,
      undo: () => {
        defaultsWritten.profile += 1
        return saveUploadProfile(profile, current.options)
      },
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
      undo: () => {
        defaultsWritten.profile += 1
        return deleteUploadProfile(profile.id)
      },
    }
  }
  const profile = await saveUploadProfile(named, options)
  await putDefaultProfile(profile.id)
  return {
    profile,
    undo: async () => {
      defaultsWritten.profile += 1
      await putDefaultProfile(null)
      await saveUploadProfile(profile, named.options)
    },
  }
}
