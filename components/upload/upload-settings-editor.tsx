import { type ComponentProps, useId } from 'react'

import { FormError } from '@/components/shared/form-error'

import { DEFAULT_PROFILE_NAME, DEFAULT_ROW } from '@/lib/client/upload-settings'
import { folderValue } from '@/lib/folders/navigation'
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
type Setting = keyof UploadSettingsOptions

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

  // A deleted profile means the Default. A deleted inherited folder is
  // ignored, just as it is when uploading.
  const profileGone =
    !!value.profileId &&
    !!data &&
    !data.profiles.some((profile) => profile.id === value.profileId)
  const profileId = withProfile && !profileGone ? value.profileId : null
  const fromAccount = (list: ProfilesData) =>
    withProfile ? settingsBase(list, profileId) : accountSettings(list)
  const inherited = base ?? (data ? fromAccount(data) : UPLOAD_DEFAULTS)
  const under = withoutMissingFolder(inherited, folders)
  const effective = effectiveSettings(under, options)
  const picked = settingsSetHere(options)
  // Which profiles exist is still unknown: wait rather than show a guess.
  const waiting = !base && can.chooseProfile && !data && !error
  const locked = disabled || waiting

  const emit = (next: UploadSettingsOptions, profile?: string | null) =>
    onChange({
      ...value,
      ...(profile !== undefined
        ? { profileId: profile }
        : profileGone && { profileId: null }),
      options: next,
    })
  const change = (setting: UploadSettingsOptions, ...drop: Setting[]) =>
    emit({ ...inheritSettings(options, ...drop), ...setting })
  const inherit = (...settings: Setting[]) =>
    emit(inheritSettings(options, ...settings))

  const folderId = effective.folderId ?? null
  const folder = folders.folders.find((entry) => entry.id === folderId)
  const missing =
    !!folderId && !folders.loading && !folders.error && !folder?.name
  const sharedFolder =
    can.share &&
    effective.visibility === 'PUBLIC' &&
    folder?.shareToken &&
    folder.name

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
              disabled={locked}
              canShare={can.share}
              onChange={(profile) => emit(options, profile)}
            />
          )}
          {can.share ? (
            <AccessChip
              id={id}
              visibility={effective.visibility}
              savedVisibility={under.visibility}
              picked={picked.visibility}
              disabled={locked}
              onVisibility={(visibility) =>
                visibility ? change({ visibility }) : inherit('visibility')
              }
            />
          ) : (
            <PrivateOnly />
          )}
          <ExpiryChip
            expiry={savedExpiry(effective.expiration)}
            action={effective.expiryAction}
            picked={picked.expiry}
            saved={expiryLabel(
              savedExpiry(under.expiration),
              under.expiryAction
            )}
            disabled={locked}
            canAct={can.act}
            // A timed expiry saves what happens then too; Never saves it alone.
            onChange={(expiry, action) =>
              change(
                expirySettings(expiry, action),
                'expiration',
                'expiryAction'
              )
            }
            onReset={() => inherit('expiration', 'expiryAction')}
          />
          {can.chooseFolder && (
            <FolderChip
              folderId={folderId}
              value={
                missing ? 'Folder unavailable' : folderValue(folderId, folders)
              }
              picked={picked.folder}
              invalid={missing}
              disabled={locked}
              saved={folderValue(under.folderId, folders)}
              onChange={(next) => change({ folderId: next })}
              onReset={() => inherit('folderId')}
            />
          )}
          {can.tag && (
            <EditorTags
              tagIds={effective.tagIds}
              picked={picked.tags}
              disabled={locked}
              saved={under.tagIds}
              onChange={(tagIds) => change({ tagIds })}
              onReset={() => inherit('tagIds')}
            />
          )}
          <MoreChip
            effective={effective}
            set={picked}
            saved={under}
            disabled={locked}
            onChange={change}
            onReset={() => inherit('randomizeFileUrls', 'shareStyle')}
          />
        </div>
        {sharedFolder && <SharedFolderNote name={sharedFolder} />}
        {!base && <FormError error={error} />}
      </div>
    </ChipWordingContext>
  )
}

/** Only subscribe to the tag list while this chip is available. */
function EditorTags(props: Omit<ComponentProps<typeof TagsChip>, 'names'>) {
  const { tags } = useTags()
  return (
    <TagsChip
      {...props}
      names={(id) => tags.find((tag) => tag.id === id)?.name}
    />
  )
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
