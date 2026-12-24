'use client'

import { type ReactNode, useRef, useState } from 'react'

import { onDemand } from '@/components/shared/on-demand'
import { Button } from '@/components/ui/button'
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { useListProfile } from '@/components/upload-profiles/profile-picker'

import {
  DEFAULT_PROFILE_NAME,
  type SavedProfiles,
  createUploadProfile,
} from '@/lib/client/upload-settings'
import { folderValue } from '@/lib/folders/navigation'
import {
  type EffectiveUploadSettings,
  expiryLabel,
  sameSettings,
  savableSettings,
  uploadSettingsParts,
} from '@/lib/uploads/choices'
import {
  PROFILE_NAME_MAX_LENGTH,
  PROFILE_TAG_LIMIT,
} from '@/lib/uploads/defaults'

import { useToast } from '@/hooks/use-toast'

import {
  AccessChip,
  ExpiryChip,
  FolderChip,
  PrivateOnly,
  ProfileChip,
  SharedFolderNote,
  TagsChip,
} from './option-chips'
import { useSaveDefaults } from './save-defaults'
import {
  FOLLOW_DEFAULT,
  type UploadOptionsState,
  profileMenu,
  withoutMissingFolder,
} from './use-upload-options'

/** Fetched the first time Manage profiles is chosen. */
const ProfileManagerDialog = onDemand(() =>
  import('@/components/upload-profiles/profile-manager-dialog').then(
    (module) => module.ProfileManagerDialog
  )
)

type Choices = UploadOptionsState['choices']
type SaveDefaults = ReturnType<typeof useSaveDefaults>

/**
 * Unpicks these chips once their choice is saved, unless they changed since:
 * what the saved settings give is then what they show.
 */
const unpick =
  (submitted: Partial<Choices>) =>
  (current: Choices): Choices => {
    const keys = Object.keys(submitted) as (keyof Choices)[]
    return keys.every((key) => current[key] === submitted[key])
      ? {
          ...current,
          ...Object.fromEntries(keys.map((key) => [key, undefined])),
        }
      : current
  }

/**
 * The options for an upload or paste as a row of chips, each showing what is
 * in effect, with the page's main action at the end. Chips for things the
 * role can't choose don't appear.
 */
export function UploadOptionsBar({
  state,
  disabled,
  passwordId,
  passwordRequest = 0,
  children,
}: {
  state: UploadOptionsState
  disabled?: boolean
  /** The password field's id, so a problem can point at it. */
  passwordId: string
  /** Changes when the page asks for the password field to open, focused. */
  passwordRequest?: number
  /** The main action, at the end of the row (its own row on phones). */
  children?: ReactNode
}) {
  const { choices, setChoices, effective, can, folders, tags } = state
  // What each chip goes back to: the profile's settings, nothing picked.
  const saved = state.unpicked
  const set = (change: Partial<Choices>) =>
    setChoices((current) => ({ ...current, ...change }))
  const defaults = useSaveDefaults()
  const folderName = (id: string | null | undefined) =>
    id ? folders.folders.find((folder) => folder.id === id)?.name : undefined

  // The page says which lists exist, so chips don't appear as they load.
  // Each chip the role can use is always there, so profiles, folders and
  // tags can be found where they're used; empty, its list makes the first.
  return (
    <div className="space-y-2">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        {/* Wraps, so every chip stays in view on phones too. */}
        <div
          role="group"
          aria-label="Upload options"
          className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 sm:gap-2"
        >
          {can.chooseProfile && (
            <BarProfileChip
              state={state}
              disabled={disabled}
              defaults={defaults}
              folderName={folderName}
            />
          )}

          {can.share ? (
            <AccessChip
              id={passwordId}
              visibility={effective.visibility}
              savedVisibility={saved.visibility}
              picked={effective.picked.visibility}
              disabled={disabled}
              onVisibility={(visibility) => set({ visibility })}
              password={{
                value: choices.password,
                problem: state.passwordProblem,
                onChange: (password) => set({ password }),
                openRequest: passwordRequest,
              }}
            />
          ) : (
            <PrivateOnly />
          )}

          <ExpiryChip
            expiry={effective.expiry}
            action={effective.expiryAction}
            picked={effective.picked.expiry}
            saved={expiryLabel(saved.expiry, saved.expiryAction)}
            disabled={disabled}
            canAct={can.act}
            onChange={(expiry, expiryAction) => set({ expiry, expiryAction })}
            onReset={() => set({ expiry: undefined, expiryAction: undefined })}
            fixedDate
            footer={
              // With profiles, Save as default is on the Profile chip.
              !can.chooseProfile && (
                <AccountExpiryFooter
                  state={state}
                  saveExpiry={defaults.saveExpiry}
                />
              )
            }
          />

          {can.chooseFolder && (
            <FolderChip
              folderId={effective.folderId}
              value={folderChipValue(state)}
              picked={effective.picked.folder}
              invalid={folders.missing}
              disabled={disabled}
              saved={folderValue(saved.folderId, folders)}
              // The saved folder chosen again is no choice at all.
              onChange={(folderId) =>
                set({
                  folderId: folderId === saved.folderId ? undefined : folderId,
                })
              }
              // Unfiled is in the list, so only a saved folder needs a way
              // back.
              onReset={
                saved.folderId ? () => set({ folderId: undefined }) : undefined
              }
            />
          )}

          {can.tag && (
            <TagsChip
              tagIds={effective.tagIds}
              names={(id) => tags.tags.find((tag) => tag.id === id)?.name}
              picked={effective.picked.tags}
              disabled={disabled}
              saved={saved.tagIds}
              limit={PROFILE_TAG_LIMIT}
              // The saved tags ticked again are no choice at all.
              onChange={(tagIds) =>
                set({
                  tagIds: sameSettings(
                    { tagIds },
                    { tagIds: [...saved.tagIds] }
                  )
                    ? undefined
                    : tagIds,
                })
              }
              onReset={() => set({ tagIds: undefined })}
            />
          )}
        </div>
        {children && (
          <div className="flex shrink-0 [&>*]:w-full sm:[&>*]:w-auto">
            {children}
          </div>
        )}
      </div>
      {folders.selected?.shareToken && effective.visibility === 'PUBLIC' && (
        <SharedFolderNote name={folders.selected.name} />
      )}
      {state.problem && (
        <p role="alert" className="text-sm text-destructive">
          {state.problem}
        </p>
      )}
    </div>
  )
}

/** What saving leaves out, because it belongs to one upload. */
function leftOut({ effective, passwordSet }: UploadOptionsState) {
  const parts = [
    effective.picked.expiry && effective.expiry.kind === 'at' && 'date',
    passwordSet && 'password',
  ].filter(Boolean)
  if (!parts.length) return undefined
  return `The ${parts.join(' and ')} ${parts.length > 1 ? 'apply' : 'applies'} to this upload only.`
}

/**
 * Saving what the chips show now: as a new profile, which is then the one
 * chosen, or as the Default.
 */
function useProfileSaving(state: UploadOptionsState, defaults: SaveDefaults) {
  const { choices, setChoices, effective, profiles } = state
  const { toast } = useToast()
  const listProfile = useListProfile()
  const data = profiles.data
  // What saving holds: the profile in effect with each pick over it.
  const options = savableSettings(state.profile?.options, effective)
  // The picks that saving takes in, to clear once it has.
  const savedPicks = (): Partial<Choices> => ({
    visibility: choices.visibility,
    folderId: choices.folderId,
    tagIds: choices.tagIds,
    ...(effective.expiry.kind !== 'at' && {
      expiry: choices.expiry,
      expiryAction: choices.expiryAction,
    }),
  })

  return {
    /** Whether saving as the Default would change it. */
    canSaveDefault: !!data && !sameSettings(options, defaultOptions(data)),
    async saveAsProfile(name: string) {
      const submitted = savedPicks()
      const note = leftOut(state)
      const created = await createUploadProfile({ name, options })
      // In the list before it is chosen: only a listed profile can be. From
      // the answer, so it stays chosen if reading the list again fails.
      listProfile(created)
      setChoices((current) => ({
        ...unpick(submitted)(current),
        profileId: created.id,
      }))
      toast({ title: `Saved as ${created.name}`, description: note })
      void defaults.settle().catch(() => {})
    },
    saveAsDefault() {
      if (!data) return
      const submitted = savedPicks()
      const chosen = choices.profileId
      void defaults.saveDefault(
        data,
        options,
        () =>
          setChoices((current) => {
            const next = unpick(submitted)(current)
            // The default is what applies with no profile picked.
            return current.profileId === chosen
              ? { ...next, profileId: undefined }
              : next
          }),
        { note: leftOut(state) }
      )
    },
  }
}

/** What the Default holds now: the default profile's settings, or none. */
function defaultOptions(data: SavedProfiles) {
  return (
    data.profiles.find(({ id }) => id === data.defaultProfileId)?.options ?? {}
  )
}

/**
 * The Profile chip on Upload and Paste: which profile the upload starts
 * from, and saving what the chips show now, as a new profile or as the
 * Default. Manage profiles opens over the page, so the chips stay as set.
 */
function BarProfileChip({
  state,
  disabled,
  defaults,
  folderName,
}: {
  state: UploadOptionsState
  disabled?: boolean
  defaults: SaveDefaults
  folderName: (id: string | null | undefined) => string | undefined
}) {
  const { setChoices, can } = state
  const chip = useRef<HTMLButtonElement>(null)
  // The name field opens as the menu closes, which must not take the focus
  // back to the chip.
  const handingOff = useRef(false)
  const [naming, setNaming] = useState(false)
  const [managing, setManaging] = useState(false)
  const shown = profileMenu({
    choice: state.choices.profileId,
    data: state.profiles.data,
    unavailable: !!state.profiles.error,
    savedDefaultId: state.saved.profile?.id ?? null,
  })
  const saving = useProfileSaving(state, defaults)
  // What a profile comes to, in the words the profiles list uses.
  const summary = (settings: EffectiveUploadSettings) => {
    const kept = withoutMissingFolder(settings, state.folders)
    return uploadSettingsParts(kept, {
      canShare: can.share,
      folderName: folderName(kept.folderId),
      tagName: (id) => state.tags.tags.find((tag) => tag.id === id)?.name,
    })
  }

  return (
    <>
      <ProfileChip
        chipRef={chip}
        rows={[
          {
            value: FOLLOW_DEFAULT,
            name: DEFAULT_PROFILE_NAME,
            summary: summary(state.defaultSettings),
          },
          ...shown.others.map((profile) => ({
            value: profile.id,
            name: profile.name,
            summary: summary({ ...state.account, ...profile.options }),
          })),
        ]}
        value={shown.value}
        // The Default is no choice at all.
        onValueChange={(value) =>
          setChoices((current) => ({
            ...current,
            profileId: value === FOLLOW_DEFAULT ? undefined : value,
          }))
        }
        chipValue={shown.chipValue}
        empty={false}
        label="Profile"
        disabled={disabled}
        onCloseAutoFocus={(event) => {
          if (!handingOff.current) return
          handingOff.current = false
          event.preventDefault()
        }}
      >
        {state.profiles.data && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => {
                handingOff.current = true
                setNaming(true)
              }}
            >
              Save as profile…
            </DropdownMenuItem>
            {saving.canSaveDefault && (
              <DropdownMenuItem onSelect={saving.saveAsDefault}>
                Save as default
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              onSelect={() =>
                ProfileManagerDialog.show(() => setManaging(true))
              }
            >
              Manage profiles
            </DropdownMenuItem>
          </>
        )}
      </ProfileChip>
      <Popover open={naming} onOpenChange={setNaming}>
        <PopoverAnchor virtualRef={chip} />
        <PopoverContent
          align="start"
          className="w-80 max-w-[calc(100vw-2rem)] p-3"
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            chip.current?.focus()
          }}
        >
          <ProfileNameForm
            onSave={async (name) => {
              await saving.saveAsProfile(name)
              setNaming(false)
            }}
          />
        </PopoverContent>
      </Popover>
      {managing && (
        <ProfileManagerDialog
          open
          onOpenChange={setManaging}
          returnFocus={chip}
        />
      )}
    </>
  )
}

/** Names the profile that Save as profile makes. Enter saves it. */
function ProfileNameForm({
  onSave,
}: {
  onSave: (name: string) => Promise<void>
}) {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const save = async () => {
    const wanted = name.trim()
    if (!wanted || busy) return
    setBusy(true)
    setError('')
    try {
      await onSave(wanted)
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : 'Couldn’t save your changes. Try again.'
      )
      setBusy(false)
    }
  }
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <Input
          autoFocus
          aria-label="Profile name"
          placeholder="Profile name"
          enterKeyHint="done"
          value={name}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
            // Never the paste form around the bar: Enter saves the profile.
            event.preventDefault()
            void save()
          }}
          maxLength={PROFILE_NAME_MAX_LENGTH}
          readOnly={busy}
          aria-invalid={!!error}
          className="min-w-0 flex-1"
        />
        <Button
          type="button"
          size="sm"
          className="h-9 shrink-0"
          disabled={busy || !name.trim()}
          onClick={() => void save()}
        >
          Save
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

/**
 * Ends the expiry menu for a role without upload profiles: saving the choice
 * as the account's own default expiry, which is the only default it has.
 */
function AccountExpiryFooter({
  state,
  saveExpiry,
}: {
  state: UploadOptionsState
  saveExpiry: SaveDefaults['saveExpiry']
}) {
  const { choices, setChoices, effective, can } = state
  const accountOnly = state.account
  const accountExpiry =
    effective.expiry.kind === 'never'
      ? ('DISABLED' as const)
      : effective.expiry.kind === 'after'
        ? effective.expiry.after
        : null
  // Offered only for a pick the role could save that differs from the
  // account's default, and only while no default profile decides it.
  const savable =
    can.saveDefaults &&
    !state.saved.profile &&
    !!accountExpiry &&
    (accountExpiry !== accountOnly.expiration ||
      (accountExpiry !== 'DISABLED' &&
        effective.expiryAction !== accountOnly.expiryAction))
  if (!savable || !accountExpiry) return null
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        onSelect={() =>
          void saveExpiry(
            {
              expiration: accountExpiry,
              action: effective.expiryAction,
              label: expiryLabel(effective.expiry, effective.expiryAction),
            },
            {
              expiration: accountOnly.expiration,
              action: accountOnly.expiryAction,
            },
            // Cleared only if it's still the choice that was saved.
            () =>
              setChoices(
                unpick({
                  expiry: choices.expiry,
                  expiryAction: choices.expiryAction,
                })
              )
          )
        }
      >
        Save as default
      </DropdownMenuItem>
    </>
  )
}

/** The folder chip's value: the folder's name, or why there's none. */
function folderChipValue({
  effective,
  folders,
  initialFolder,
}: UploadOptionsState) {
  if (folders.missing) return 'Folder unavailable'
  if (!effective.folderId) return 'Unfiled'
  if (folders.selected) return folders.selected.name
  // The saved folder, which the list failed to name.
  if (folders.unchecked) return 'Saved folder'
  return initialFolder?.id === effective.folderId
    ? initialFolder.name
    : 'Loading folder…'
}
