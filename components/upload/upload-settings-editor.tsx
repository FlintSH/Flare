import { useId } from 'react'

import { DEFAULT_PROFILE_NAME, DEFAULT_ROW } from '@/lib/client/upload-settings'
import {
  type EffectiveUploadSettings,
  type UploadSettingsOptions,
  accountSettings,
  effectiveSettings,
  expiryLabel,
  expirySettings,
  inheritSettings,
  savedExpiry,
  settingsBase,
  settingsSetHere,
} from '@/lib/uploads/choices'
import { UPLOAD_DEFAULTS } from '@/lib/uploads/defaults'

import { useFolders } from '@/hooks/use-folders'
import { useTags } from '@/hooks/use-tags'

import { useUploadProfiles } from '../upload-profiles/profile-picker'
import {
  ChipWordingContext,
  DEFAULT_WORDING,
  SETTINGS_WORDING,
} from './chip-wording'
import {
  AccessChip,
  ExpiryChip,
  FolderChip,
  MoreChip,
  PrivateOnly,
  ProfileChip,
  SharedFolderNote,
  TagsChip,
} from './option-chips'
import {
  type UploadAbilities,
  useSettingsSummary,
  useUploadAbilities,
  withoutMissingFolder,
} from './use-upload-options'

/** Saved upload settings: a connection's, a profile's or the Default's. */
export type UploadSettingsValue = {
  /**
   * The profile to start from, with `withProfile`. Left out or null: the
   * Default.
   */
  profileId?: string | null
  /** What is set here. A setting left out is inherited. */
  options: UploadSettingsOptions
}

type ProfilesData = NonNullable<ReturnType<typeof useUploadProfiles>['data']>
type Folders = ReturnType<typeof useFolders>
type Setting = keyof UploadSettingsOptions

/** What the chips share: the settings, what they sit over, and changing them. */
type Editing = {
  /** The settings in effect: what is set here over `under`. */
  effective: EffectiveUploadSettings
  /** What a setting left out is inherited from. */
  under: EffectiveUploadSettings
  /** Which chips set something here. */
  set: ReturnType<typeof settingsSetHere>
  disabled: boolean
  /** Sets these settings here, after returning `drop` to inherited. */
  change: (setting: UploadSettingsOptions, ...drop: Setting[]) => void
  /** Returns these settings to inherited. */
  inherit: (...settings: Setting[]) => void
}

/**
 * What the settings are inherited from, and the profile they start from. A
 * profile that is gone is no choice (the Default applies), and an inherited
 * folder that is gone is ignored, as uploads ignore it.
 */
function inheritance({
  base,
  data,
  withProfile,
  value,
  folders,
}: {
  base: EffectiveUploadSettings | undefined
  data: ProfilesData | null | undefined
  withProfile: boolean
  value: UploadSettingsValue
  folders: Folders
}) {
  const profileGone =
    !!value.profileId &&
    !!data &&
    !data.profiles.some((profile) => profile.id === value.profileId)
  const profileId = withProfile && !profileGone ? value.profileId : null
  const fromAccount = (list: ProfilesData) =>
    withProfile ? settingsBase(list, profileId) : accountSettings(list)
  const inherited = base ?? (data ? fromAccount(data) : UPLOAD_DEFAULTS)
  return {
    profileGone,
    profileId,
    under: withoutMissingFolder(inherited, folders),
  }
}

/**
 * The Upload page's chips as an editor for saved settings. Without `base`, a
 * setting left out is inherited from the account's own settings, or with
 * `withProfile` from the chosen profile over them.
 */
export function UploadSettingsEditor({
  value,
  onChange,
  withProfile = false,
  disabled = false,
  base,
  inherits = true,
}: {
  value: UploadSettingsValue
  onChange: (value: UploadSettingsValue) => void
  /** Adds the Profile chip, for settings that start from a profile. */
  withProfile?: boolean
  disabled?: boolean
  /** What the settings are inherited from, when not the account's. */
  base?: EffectiveUploadSettings
  /** False for the Default: nothing is marked as set here or can go back. */
  inherits?: boolean
}) {
  const id = useId()
  const can = useUploadAbilities()
  const { data, error } = useUploadProfiles()
  const folders = useFolders()
  const { options } = value
  const { profileGone, profileId, under } = inheritance({
    base,
    data,
    withProfile,
    value,
    folders,
  })
  // Which profiles exist is still unknown: wait rather than show a guess.
  const waiting = waitingForProfiles(base, can, data, error)

  const emit = (next: UploadSettingsOptions, profile?: string | null) =>
    onChange({
      ...value,
      ...(profile !== undefined
        ? { profileId: profile }
        : profileGone && { profileId: null }),
      options: next,
    })
  const editing: Editing = {
    effective: effectiveSettings(under, options),
    under,
    set: settingsSetHere(options),
    disabled: disabled || waiting,
    change: (setting, ...drop) =>
      emit({ ...inheritSettings(options, ...drop), ...setting }),
    inherit: (...settings) => emit(inheritSettings(options, ...settings)),
  }
  const sharedFolder = sharedFolderName(editing.effective, can, folders)

  return (
    <ChipWordingContext value={inherits ? SETTINGS_WORDING : DEFAULT_WORDING}>
      <div className="space-y-2">
        <div
          role="group"
          aria-label="Upload settings"
          aria-busy={waiting}
          className="flex min-w-0 flex-wrap items-center gap-1.5 sm:gap-2"
        >
          {withProfile && can.chooseProfile && (
            <EditorProfile
              data={data}
              profileId={profileId}
              disabled={editing.disabled}
              canShare={can.share}
              onChange={(profile) => emit(options, profile)}
            />
          )}
          <EditorAccess id={id} editing={editing} canShare={can.share} />
          <EditorExpiry editing={editing} canAct={can.act} />
          {can.chooseFolder && (
            <EditorFolder editing={editing} folders={folders} />
          )}
          {can.tag && <EditorTags editing={editing} />}
          <EditorMore editing={editing} />
        </div>
        {sharedFolder && <SharedFolderNote name={sharedFolder} />}
        {error && !base && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
    </ChipWordingContext>
  )
}

function waitingForProfiles(
  base: EffectiveUploadSettings | undefined,
  can: UploadAbilities,
  data: ProfilesData | null | undefined,
  error: string
) {
  return !base && can.chooseProfile && !data && !error
}

/** The shared folder public uploads would also appear in, if any. */
function sharedFolderName(
  effective: EffectiveUploadSettings,
  can: UploadAbilities,
  folders: Folders
) {
  if (!can.share || effective.visibility !== 'PUBLIC') return null
  const folder = folders.folders.find(({ id }) => id === effective.folderId)
  return folder?.shareToken ? folder.name : null
}

/**
 * Which profile the settings start from: the Default first, then the other
 * profiles by name. The profile that is the default is the Default's row,
 * so it has none of its own.
 */
function EditorProfile({
  data,
  profileId,
  disabled,
  canShare,
  onChange,
}: {
  data: ProfilesData | null | undefined
  /** The profile chosen; null or left out for the Default. */
  profileId: string | null | undefined
  disabled: boolean
  canShare: boolean
  onChange: (profileId: string | null) => void
}) {
  const summary = useSettingsSummary(canShare)
  const comesTo = (id: string | null) =>
    summary(data ? settingsBase(data, id) : UPLOAD_DEFAULTS)
  const others = (data?.profiles ?? []).filter(
    (profile) => profile.id !== data?.defaultProfileId
  )
  const chosen = others.find((profile) => profile.id === profileId)
  return (
    <ProfileChip
      rows={[
        {
          value: DEFAULT_ROW,
          name: DEFAULT_PROFILE_NAME,
          summary: comesTo(null),
        },
        ...others.map((profile) => ({
          value: profile.id,
          name: profile.name,
          summary: comesTo(profile.id),
        })),
      ]}
      value={chosen?.id ?? DEFAULT_ROW}
      onValueChange={(next) => onChange(next === DEFAULT_ROW ? null : next)}
      chipValue={chosen?.name ?? DEFAULT_PROFILE_NAME}
      empty={!chosen}
      disabled={disabled}
    />
  )
}

function EditorAccess({
  id,
  editing,
  canShare,
}: {
  id: string
  editing: Editing
  canShare: boolean
}) {
  if (!canShare) return <PrivateOnly />
  return (
    <AccessChip
      id={id}
      visibility={editing.effective.visibility}
      savedVisibility={editing.under.visibility}
      picked={editing.set.visibility}
      disabled={editing.disabled}
      onVisibility={(next) =>
        next
          ? editing.change({ visibility: next })
          : editing.inherit('visibility')
      }
    />
  )
}

function EditorExpiry({
  editing,
  canAct,
}: {
  editing: Editing
  canAct: UploadAbilities['act']
}) {
  const { effective, under } = editing
  return (
    <ExpiryChip
      expiry={savedExpiry(effective.expiration)}
      action={effective.expiryAction}
      picked={editing.set.expiry}
      saved={expiryLabel(savedExpiry(under.expiration), under.expiryAction)}
      disabled={editing.disabled}
      canAct={canAct}
      // A timed expiry saves what happens then too; Never saves it alone.
      onChange={(expiry, action) =>
        editing.change(
          expirySettings(expiry, action),
          'expiration',
          'expiryAction'
        )
      }
      onReset={() => editing.inherit('expiration', 'expiryAction')}
    />
  )
}

function EditorFolder({
  editing,
  folders,
}: {
  editing: Editing
  folders: Folders
}) {
  const folderId = editing.effective.folderId ?? null
  const name = (id: string | null | undefined) =>
    folders.folders.find((folder) => folder.id === id)?.name
  const known = !folders.loading && !folders.error
  const gone = !!folderId && known && !name(folderId)
  return (
    <FolderChip
      folderId={folderId}
      value={folderValue(folderId, name(folderId), gone, folders.loading)}
      picked={editing.set.folder}
      invalid={gone}
      disabled={editing.disabled}
      saved={name(editing.under.folderId) ?? 'Unfiled'}
      onChange={(next) => editing.change({ folderId: next })}
      onReset={() => editing.inherit('folderId')}
    />
  )
}

/** What the folder chip says: the folder's name, or why there is none. */
function folderValue(
  folderId: string | null,
  name: string | undefined,
  gone: boolean,
  loading: boolean
) {
  if (gone) return 'Folder unavailable'
  if (!folderId) return 'Unfiled'
  return name ?? (loading ? 'Loading folder…' : 'Folder')
}

function EditorTags({ editing }: { editing: Editing }) {
  const { tags } = useTags()
  return (
    <TagsChip
      tagIds={editing.effective.tagIds}
      names={(id) => tags.find((tag) => tag.id === id)?.name}
      picked={editing.set.tags}
      disabled={editing.disabled}
      saved={editing.under.tagIds}
      onChange={(tagIds) => editing.change({ tagIds })}
      onReset={() => editing.inherit('tagIds')}
    />
  )
}

function EditorMore({ editing }: { editing: Editing }) {
  const { effective, under } = editing
  return (
    <MoreChip
      randomNames={effective.randomizeFileUrls}
      shareStyle={effective.shareStyle}
      set={{ naming: editing.set.naming, page: editing.set.page }}
      saved={{
        randomNames: under.randomizeFileUrls,
        shareStyle: under.shareStyle,
      }}
      disabled={editing.disabled}
      onRandomNames={(randomizeFileUrls) =>
        editing.change({ randomizeFileUrls })
      }
      onShareStyle={(shareStyle) => editing.change({ shareStyle })}
      onReset={() => editing.inherit('randomizeFileUrls', 'shareStyle')}
    />
  )
}
