/**
 * The list of upload settings on Profile › Uploads: the Default first, then
 * the saved profiles, and what each row and dialog says. No React, so the
 * words and the account-only path can be tested on their own.
 */
import type { ProfilePatch } from '@/lib/client/profile'
import { DEFAULT_PROFILE_NAME } from '@/lib/client/upload-settings'
import {
  type EffectiveUploadSettings,
  type UploadSettingsOptions,
  accountSettings,
  effectiveSettings,
  uploadSettingsSummary,
} from '@/lib/uploads/choices'
import {
  UPLOAD_DEFAULTS,
  type UploadProfileOptions,
  type UploadProfileUse,
  type UploadProfileView,
  uploadRecipeSchema,
} from '@/lib/uploads/schema'

/** What the profile list says is saved, as far as the rows need. */
export type SavedSettings = {
  profiles: readonly UploadProfileView[]
  defaultProfileId: string | null
  accountOptions: UploadProfileOptions
}

/** The key of the first row, whichever profile is the Default. */
export const DEFAULT_ROW = 'default'

export type SettingsRow = {
  /** `DEFAULT_ROW` for the first row, the profile's id for the others. */
  key: string
  /** The profile the row is; null for the Default without a profile. */
  profile: UploadProfileView | null
  /** Whether uploads that choose nothing use this row. */
  isDefault: boolean
  name: string
  /** What an upload with these settings gets. */
  settings: EffectiveUploadSettings
}

/**
 * The rows: the Default, which is the default profile or, without one, the
 * account's own settings, then every other profile in the order saved.
 */
export function settingsRows(saved: SavedSettings): SettingsRow[] {
  const account = accountSettings(saved)
  const current =
    saved.profiles.find(({ id }) => id === saved.defaultProfileId) ?? null
  const row = (
    profile: UploadProfileView,
    isDefault: boolean
  ): SettingsRow => ({
    key: isDefault ? DEFAULT_ROW : profile.id,
    profile,
    isDefault,
    name: profile.name,
    settings: effectiveSettings(account, profile.options),
  })
  return [
    current
      ? row(current, true)
      : {
          key: DEFAULT_ROW,
          profile: null,
          isDefault: true,
          name: DEFAULT_PROFILE_NAME,
          settings: account,
        },
    ...saved.profiles
      .filter((profile) => profile !== current)
      .map((profile) => row(profile, false)),
  ]
}

/**
 * Whether the Default goes by that name alone: it is no profile yet, or the
 * profile made to hold it. It is then only edited: it has no name to change
 * and nothing to delete, and "Use as default" on another profile copies
 * that profile's settings into it instead of taking its place.
 */
export function isPlainDefault(
  row: Pick<SettingsRow, 'profile' | 'isDefault'>
) {
  return (
    row.isDefault && (!row.profile || row.profile.name === DEFAULT_PROFILE_NAME)
  )
}

/** "Blog uploader", "ShareX and CI", "ShareX, CI and 2 more". */
export function namesInWords(names: readonly string[]) {
  if (names.length <= 1) return names[0] ?? ''
  if (names.length === 2) return `${names[0]} and ${names[1]}`
  const rest = names.length - 2
  return rest === 1
    ? `${names[0]}, ${names[1]} and ${names[2]}`
    : `${names[0]}, ${names[1]} and ${rest} more`
}

/**
 * What deleting a profile changes, one sentence each, for the dialog that
 * asks first. The connections bound to it keep uploading as they do (its
 * settings are copied onto each); when it is the default, new uploads get
 * the account's own settings.
 */
export function deleteConsequences({
  usedBy,
  isDefault,
  account,
  canShare,
}: {
  usedBy: readonly UploadProfileUse[]
  isDefault: boolean
  /** What the Default is without a profile. */
  account: EffectiveUploadSettings
  canShare: boolean
}) {
  const lines: string[] = []
  if (usedBy.length)
    lines.push(
      `${namesInWords(usedBy.map((use) => use.name))} ${usedBy.length === 1 ? 'keeps' : 'keep'} these settings.`
    )
  if (isDefault)
    lines.push(
      `New uploads will be ${uploadSettingsSummary(account, { canShare })}.`
    )
  lines.push('Files already uploaded stay as they are.')
  return lines
}

/**
 * The account's own upload defaults, which every role with "Edit profile"
 * can change. They are all a role without upload profiles can save.
 */
export type AccountDefaults = {
  randomizeFileUrls: boolean
  defaultFileExpiration: UploadProfileOptions['expiration'] | null
  defaultFileExpirationAction: UploadProfileOptions['expiryAction'] | null
}

/** The settings the account itself holds, as the editor's chips name them. */
export const ACCOUNT_SETTINGS = [
  'expiration',
  'expiryAction',
  'randomizeFileUrls',
] as const satisfies readonly (keyof UploadSettingsOptions)[]

/**
 * What the account's settings sit over: Flare's own defaults. The saved
 * expiry action stays underneath, so choosing an expiry starts from it.
 */
export function accountDefaultsBase(
  account: AccountDefaults
): EffectiveUploadSettings {
  return {
    ...UPLOAD_DEFAULTS,
    expiryAction:
      account.defaultFileExpirationAction ?? UPLOAD_DEFAULTS.expiryAction,
  }
}

/** The account's settings as the editor holds them: only what differs. */
export function accountDefaultsOptions(
  account: AccountDefaults
): UploadSettingsOptions {
  const expiration = account.defaultFileExpiration ?? 'DISABLED'
  return {
    ...(expiration !== 'DISABLED' && {
      expiration,
      expiryAction:
        account.defaultFileExpirationAction ?? UPLOAD_DEFAULTS.expiryAction,
    }),
    ...(account.randomizeFileUrls && { randomizeFileUrls: true }),
  }
}

/**
 * The account fields to write so the account holds `options`; null when
 * nothing changes. An expiry action is only written with an expiry, so
 * choosing Never keeps the action saved before.
 */
export function accountDefaultsPatch(
  account: AccountDefaults,
  options: UploadSettingsOptions
): ProfilePatch | null {
  const expiration = options.expiration ?? 'DISABLED'
  const action = expiration === 'DISABLED' ? undefined : options.expiryAction
  const random = options.randomizeFileUrls ?? false
  const patch: ProfilePatch = {
    ...(expiration !== (account.defaultFileExpiration ?? 'DISABLED') && {
      defaultFileExpiration: expiration,
    }),
    ...(action &&
      action !== account.defaultFileExpirationAction && {
        defaultFileExpirationAction: action,
      }),
    ...(random !== account.randomizeFileUrls && { randomizeFileUrls: random }),
  }
  return Object.keys(patch).length ? patch : null
}

/**
 * A profile read from an exported file, with the tags and the folder that
 * are not this account's left out: the file may come from another account,
 * and a profile can only name its own. `left` says what was left out.
 * `known` is null for a list that hasn't loaded, which leaves that part as
 * the file has it for the server to judge.
 */
export function profileFromFile(
  content: unknown,
  known: {
    tagIds: readonly string[] | null
    folderIds: readonly string[] | null
  }
): { name: string; options: UploadSettingsOptions; left: string | null } {
  const { name, options } = uploadRecipeSchema.parse(content).profile
  const { tagIds, folderId, ...rest } = options
  const ownTags = known.tagIds && new Set(known.tagIds)
  const kept =
    tagIds && ownTags ? tagIds.filter((id) => ownTags.has(id)) : tagIds
  const lostTags = (tagIds?.length ?? 0) - (kept?.length ?? 0)
  const lostFolder =
    !!folderId && !!known.folderIds && !known.folderIds.includes(folderId)
  const lost = [
    lostTags > 0 && `${lostTags} ${lostTags === 1 ? 'tag' : 'tags'}`,
    lostFolder && 'the folder',
  ].filter(Boolean)
  const one = lostTags + Number(lostFolder) === 1
  return {
    name,
    options: {
      ...rest,
      // With every tag left out, the profile says nothing about tags.
      ...(kept && (kept.length > 0 || lostTags === 0) && { tagIds: kept }),
      ...(folderId !== undefined && !lostFolder && { folderId }),
    },
    left: lost.length
      ? `Left out ${lost.join(' and ')}, which ${one ? 'isn’t' : 'aren’t'} in your account.`
      : null,
  }
}
