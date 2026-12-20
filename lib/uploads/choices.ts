/**
 * What someone picks for one upload or paste on top of their saved settings,
 * and what that comes to. The precedence is `mergeUploadOptions`': each choice
 * left unset falls back to the profile, then the account. Browser-safe.
 */
import { format } from 'date-fns'

import type { UploadOptions } from './client'
import { UPLOAD_DEFAULTS, type UploadProfileOptions } from './defaults'

export type Visibility = 'PUBLIC' | 'PRIVATE'
export type ExpiryAction = 'DELETE' | 'SET_PRIVATE'
export type RelativeExpiration = 'HOUR' | 'DAY' | 'WEEK' | 'MONTH'

/** When files expire: never, a time after each arrives, or a set moment. */
export type Expiry =
  | { kind: 'never' }
  | { kind: 'after'; after: RelativeExpiration }
  | { kind: 'at'; at: Date }

/**
 * Saved upload settings, as a profile, a connection or the Default holds
 * them. A setting left out is inherited from what they sit over.
 */
export type UploadSettingsOptions = UploadProfileOptions & {
  /** Null: no folder, whatever is inherited. */
  folderId?: string | null
}

/** Saved settings with every one known: nothing left to inherit. */
export type EffectiveUploadSettings = Required<UploadProfileOptions> & {
  folderId?: string | null
}

export type UploadChoices = {
  /** Undefined: the account's default profile. Null: account settings only. */
  profileId?: string | null
  /** Undefined: the profile's folder. Null: no folder. */
  folderId?: string | null
  visibility?: Visibility
  password: string
  expiry?: Expiry
  expiryAction?: ExpiryAction
  /** Undefined: the profile's tags. */
  tagIds?: readonly string[]
}

export const NO_CHOICES: UploadChoices = { password: '' }

/** The settings the server will use, and which of them were picked here. */
export type EffectiveUpload = {
  visibility: Visibility
  expiry: Expiry
  expiryAction: ExpiryAction
  tagIds: readonly string[]
  folderId: string | null
  /**
   * The saved folder could not be checked, because the folder list failed to
   * load. A request leaves it to the saved settings, which ignore a folder
   * that is gone, rather than name one that may be.
   */
  folderUnchecked?: boolean
  randomizeFileUrls: boolean
  shareStyle: NonNullable<UploadProfileOptions['shareStyle']>
  picked: {
    visibility: boolean
    expiry: boolean
    tags: boolean
    folder: boolean
  }
}

export const RELATIVE_EXPIRATIONS: readonly {
  value: RelativeExpiration
  label: string
}[] = [
  { value: 'HOUR', label: '1 hour' },
  { value: 'DAY', label: '1 day' },
  { value: 'WEEK', label: '1 week' },
  { value: 'MONTH', label: '1 month' },
]

const afterLabel = (after: RelativeExpiration) =>
  RELATIVE_EXPIRATIONS.find((option) => option.value === after)?.label ?? after

export function savedExpiry(
  expiration: Required<UploadProfileOptions>['expiration']
): Expiry {
  return expiration === 'DISABLED'
    ? { kind: 'never' }
    : { kind: 'after', after: expiration }
}

/**
 * `saved` is the profile's settings over the account's, as the server merges
 * them. A role that can't share uploads privately whatever is picked.
 */
export function effectiveUpload(
  saved: EffectiveUploadSettings,
  choices: UploadChoices,
  canShare: boolean
): EffectiveUpload {
  return {
    visibility: canShare ? (choices.visibility ?? saved.visibility) : 'PRIVATE',
    expiry: choices.expiry ?? savedExpiry(saved.expiration),
    expiryAction: choices.expiryAction ?? saved.expiryAction,
    tagIds: choices.tagIds ?? saved.tagIds,
    folderId:
      choices.folderId !== undefined
        ? choices.folderId
        : (saved.folderId ?? null),
    randomizeFileUrls: saved.randomizeFileUrls,
    shareStyle: saved.shareStyle,
    picked: {
      visibility: canShare && choices.visibility !== undefined,
      expiry:
        choices.expiry !== undefined || choices.expiryAction !== undefined,
      tags: choices.tagIds !== undefined,
      folder: choices.folderId !== undefined,
    },
  }
}

/** What the request sends: only what was picked, so the rest stays saved. */
export function uploadOptionsFor(choices: UploadChoices): UploadOptions {
  const { expiry } = choices
  return {
    profileId: choices.profileId,
    folderId: choices.folderId,
    visibility: choices.visibility,
    password: choices.password || undefined,
    ...(expiry?.kind === 'never' && { expiresAt: null }),
    ...(expiry?.kind === 'after' && { expiration: expiry.after }),
    ...(expiry?.kind === 'at' && { expiresAt: expiry.at }),
    expiryAction: choices.expiryAction,
    tagIds: choices.tagIds,
  }
}

/**
 * The request for a file that waits its turn: every setting it was added
 * with spelled out, so a profile or default changed meanwhile can't change
 * what it gets. A relative expiration stays relative, counted from when the
 * file arrives. Visibility, tags and the folder are sent only where the role
 * may choose them; without that the server decides them the same way either
 * way. A saved folder that could not be checked is left to the server too.
 */
export function pinnedUploadOptions(
  choices: UploadChoices,
  effective: EffectiveUpload,
  can: { share: boolean; tag: boolean; folder: boolean }
): UploadOptions {
  return uploadOptionsFor({
    ...choices,
    folderId:
      can.folder && !effective.folderUnchecked ? effective.folderId : undefined,
    visibility: can.share ? effective.visibility : undefined,
    expiry: effective.expiry,
    expiryAction:
      effective.expiry.kind === 'never' ? undefined : effective.expiryAction,
    tagIds: can.tag ? effective.tagIds : undefined,
  })
}

/**
 * What a drop or a paste sends with its files: the folder open in Files, and
 * nothing else, so the saved settings decide the rest. Without an open
 * folder that includes the folder, which the Default may name.
 */
export function quickUploadOptions(openFolderId: string | null): UploadOptions {
  return openFolderId ? { folderId: openFolderId } : {}
}

/** "Never expires", "Deleted after 1 day", "Private on Nov 30, 3:00 PM". */
export function expiryLabel(expiry: Expiry, action: ExpiryAction) {
  if (expiry.kind === 'never') return 'Never expires'
  const verb = action === 'SET_PRIVATE' ? 'Private' : 'Deleted'
  return expiry.kind === 'after'
    ? `${verb} after ${afterLabel(expiry.after)}`
    : `${verb} ${format(expiry.at, 'MMM d, p')}`
}

/**
 * What a plain upload gets from saved settings, in words for one line: its
 * visibility and when it expires.
 */
export function savedOutcome(
  saved: Pick<
    EffectiveUploadSettings,
    'visibility' | 'expiration' | 'expiryAction'
  >,
  canShare: boolean
) {
  return {
    visibility:
      canShare && saved.visibility === 'PUBLIC'
        ? ('PUBLIC' as const)
        : ('PRIVATE' as const),
    expires: expiryLabel(savedExpiry(saved.expiration), saved.expiryAction),
  }
}

/** The settings in effect: each one `options` sets, over `base`. */
export function effectiveSettings(
  base: EffectiveUploadSettings,
  options: UploadSettingsOptions
): EffectiveUploadSettings {
  // A setting present but undefined is inherited too.
  const set = Object.fromEntries(
    Object.entries(options).filter(([, value]) => value !== undefined)
  )
  return { ...base, ...set }
}

/** What the upload profiles' list says about the account. */
type ProfileSettings = {
  accountOptions: UploadProfileOptions
  profiles: readonly { id: string; options: UploadSettingsOptions }[]
  defaultProfileId: string | null
}

/** The account's own settings, as an upload with no profile gets. */
export function accountSettings({
  accountOptions,
}: Pick<ProfileSettings, 'accountOptions'>): EffectiveUploadSettings {
  return { ...UPLOAD_DEFAULTS, ...accountOptions }
}

/**
 * What saved settings sit over: the account's own, with a profile's over
 * them. The profile is the one named, or the default when none is (a
 * connection without a profile uploads with the default). A profile that is
 * gone gives the account's settings.
 */
export function settingsBase(
  data: ProfileSettings,
  profileId?: string | null
): EffectiveUploadSettings {
  const id = profileId ?? data.defaultProfileId
  const profile = id ? data.profiles.find((entry) => entry.id === id) : null
  return effectiveSettings(accountSettings(data), profile?.options ?? {})
}

/** Which settings `options` sets itself, by the chip that shows each. */
export function settingsSetHere(options: UploadSettingsOptions) {
  return {
    visibility: options.visibility !== undefined,
    expiry:
      options.expiration !== undefined || options.expiryAction !== undefined,
    folder: options.folderId !== undefined,
    tags: options.tagIds !== undefined,
    naming: options.randomizeFileUrls !== undefined,
    page: options.shareStyle !== undefined,
  }
}

/** `options` without these settings, which are inherited again. */
export function inheritSettings(
  options: UploadSettingsOptions,
  ...settings: (keyof UploadSettingsOptions)[]
): UploadSettingsOptions {
  const dropped = new Set<string>(settings)
  return Object.fromEntries(
    Object.entries(options).filter(
      ([key, value]) => !dropped.has(key) && value !== undefined
    )
  )
}

/**
 * An expiry as saved settings hold it. A timed one saves what happens then
 * too, so it stays as chosen; a fixed date can't be saved and sets nothing.
 */
export function expirySettings(
  expiry: Expiry,
  action: ExpiryAction
): Pick<UploadSettingsOptions, 'expiration' | 'expiryAction'> {
  if (expiry.kind === 'never') return { expiration: 'DISABLED' }
  if (expiry.kind === 'after')
    return { expiration: expiry.after, expiryAction: action }
  return {}
}

/**
 * The settings to save from what is chosen for one upload: the profile the
 * choices were made over, with each pick on top. A password and a fixed
 * date belong to one upload and are left out.
 */
export function savableSettings(
  profile: UploadSettingsOptions | null | undefined,
  effective: EffectiveUpload
): UploadSettingsOptions {
  const { picked } = effective
  return {
    ...inheritSettings(profile ?? {}),
    ...(picked.visibility && { visibility: effective.visibility }),
    ...(picked.expiry &&
      expirySettings(effective.expiry, effective.expiryAction)),
    ...(picked.folder && { folderId: effective.folderId }),
    ...(picked.tags && { tagIds: [...effective.tagIds] }),
  }
}

/** Whether two sets of saved settings are the same (tag order aside). */
export function sameSettings(
  a: UploadSettingsOptions,
  b: UploadSettingsOptions
) {
  const left = inheritSettings(a)
  const right = inheritSettings(b)
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]) as Set<
    keyof UploadSettingsOptions
  >
  return [...keys].every((key) => {
    if (key !== 'tagIds') return left[key] === right[key]
    if (!left.tagIds || !right.tagIds) return false
    const leftSet = new Set(left.tagIds)
    const rightSet = new Set(right.tagIds)
    return (
      leftSet.size === rightSet.size &&
      [...leftSet].every((id) => rightSet.has(id))
    )
  })
}

/** What a summary of saved settings knows beyond the settings themselves. */
export type UploadSummaryContext = {
  /** False for a role that can't share: its uploads are private. */
  canShare?: boolean
  /** The name of the folder the settings name, when they name one. */
  folderName?: string | null
  /**
   * A tag's name, by its id. With it the tags are named ("blog, wip and 2
   * more"); without it, or until every name is known, they are counted.
   */
  tagName?: (id: string) => string | undefined
}

/** "blog", "blog, wip", "blog, wip and 2 more": two names, then how many more. */
export function tagsInWords(names: readonly string[]) {
  const rest = names.length - 2
  const shown = names.slice(0, 2).join(', ')
  return rest > 0 ? `${shown} and ${rest} more` : shown
}

/** The tags uploads get, by name where the names are known, else counted. */
function tagsPart(
  tagIds: readonly string[],
  tagName: UploadSummaryContext['tagName']
) {
  const names = tagName ? tagIds.map(tagName) : []
  const known = names.filter((name) => name !== undefined)
  // In one order wherever they show, whichever was ticked first.
  if (known.length && known.length === tagIds.length)
    return tagsInWords(known.sort((a, b) => a.localeCompare(b)))
  return `${tagIds.length} ${tagIds.length === 1 ? 'tag' : 'tags'}`
}

/**
 * Saved settings in words, as short parts: "Public", "Never expires",
 * "Unfiled" or "into Receipts", then the tags when there are any ("blog,
 * wip and 2 more", or "2 tags" without `tagName`). Every list, menu and
 * line that sums up upload settings uses these.
 */
export function uploadSettingsParts(
  settings: EffectiveUploadSettings,
  { canShare = true, folderName, tagName }: UploadSummaryContext = {}
): string[] {
  const outcome = savedOutcome(settings, canShare)
  return [
    outcome.visibility === 'PUBLIC' ? 'Public' : 'Private',
    outcome.expires,
    settings.folderId ? `into ${folderName ?? 'a folder'}` : 'Unfiled',
    ...(settings.tagIds.length ? [tagsPart(settings.tagIds, tagName)] : []),
  ]
}

/** `uploadSettingsParts` on one line: "Public · Never expires · Unfiled". */
export function uploadSettingsSummary(
  settings: EffectiveUploadSettings,
  context?: UploadSummaryContext
) {
  return uploadSettingsParts(settings, context).join(' · ')
}

/**
 * The action to keep when an expiration is picked: the current one if the
 * role may use it, else the one it may, else none (only Never is possible).
 */
export function permittedAction(
  action: ExpiryAction,
  canAct: (action: ExpiryAction) => boolean
): ExpiryAction | null {
  if (canAct(action)) return action
  const other = action === 'DELETE' ? 'SET_PRIVATE' : 'DELETE'
  return canAct(other) ? other : null
}

/**
 * Why an expiration the role can't carry out would fail, before any byte is
 * sent: the server refuses it after the upload otherwise.
 */
export function expiryProblem(
  effective: Pick<EffectiveUpload, 'expiry' | 'expiryAction'>,
  canAct: (action: ExpiryAction) => boolean
): string | null {
  if (effective.expiry.kind === 'never' || canAct(effective.expiryAction))
    return null
  const other = effective.expiryAction === 'DELETE' ? 'SET_PRIVATE' : 'DELETE'
  if (!canAct(other))
    return 'Your role can’t schedule expirations. Choose Never under Expires.'
  return effective.expiryAction === 'DELETE'
    ? 'Your role can’t delete files when they expire. Choose Make it private or Never under Expires.'
    : 'Your role can’t make files private when they expire. Choose Delete it or Never under Expires.'
}
