import { useEffect, useRef, useState } from 'react'

import { MoreHorizontal, Plus } from 'lucide-react'

import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { ErrorAlert } from '@/components/shared/error-alert'
import { MetaLine } from '@/components/shared/meta-line'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { cardTitleClassName } from '@/components/ui/card'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useSaveDefaults } from '@/components/upload/save-defaults'
import { useSettingsSummary } from '@/components/upload/use-upload-options'

import { setDefaultProfile } from '@/lib/client/profile'
import { errorMessage } from '@/lib/client/request'
import {
  DEFAULT_NAME_TAKEN,
  DEFAULT_PROFILE_NAME,
  createUploadProfile,
  deleteUploadProfile,
  isDefaultName,
  saveDefaultUploadSettings,
  saveUploadProfile,
} from '@/lib/client/upload-settings'
import { accountSettings } from '@/lib/uploads/choices'
import type { UploadProfileView } from '@/lib/uploads/defaults'

import { toastError } from '@/hooks/toast-error'
import { useAccountRefresh } from '@/hooks/use-account-query'
import { useNewIntent } from '@/hooks/use-new-intent'
import { dismissToast, toast } from '@/hooks/use-toast'

import {
  type EditorDraft,
  type EditorTarget,
  ProfileEditor,
} from './profile-editor'
import { UPLOAD_PROFILES, useUploadProfiles } from './profile-picker'
import {
  type SettingsRow,
  deleteConsequences,
  isPlainDefault,
  settingsRows,
} from './settings-list'

const SAVE_FAILED = 'Couldn’t save your changes. Try again.'

/** The editor's state: what it is open on, and where the focus goes after. */
function useEditor() {
  const [target, setTarget] = useState<EditorTarget | null>(null)
  const [open, setOpen] = useState(false)
  const returnTo = useRef<HTMLElement | null>(null)
  return {
    target,
    open,
    setOpen,
    show(next: EditorTarget, from: HTMLElement | null) {
      returnTo.current = from
      setTarget(next)
      setOpen(true)
    },
    onCloseAutoFocus(event: Event) {
      if (!returnTo.current?.isConnected) return
      event.preventDefault()
      returnTo.current.focus()
    },
  }
}

function editorTarget(row: SettingsRow): EditorTarget {
  return !row.profile || isPlainDefault(row)
    ? { kind: 'default', profile: row.profile }
    : { kind: 'profile', profile: row.profile, isDefault: row.isDefault }
}

async function whileBusy(
  setBusy: (busy: boolean) => void,
  work: () => Promise<void>
) {
  setBusy(true)
  try {
    await work()
  } finally {
    setBusy(false)
  }
}

/** The first row's button, where the focus returns from the Default's editor. */
const firstRow = (list: HTMLElement | null) =>
  list?.querySelector<HTMLElement>('li > button') ?? null

/** A profile's menu button in the list, if its row is there. */
const menuButtonIn = (list: HTMLElement | null, profileId: string) =>
  [...(list?.querySelectorAll<HTMLElement>('[data-profile]') ?? [])].find(
    (button) => button.dataset.profile === profileId
  )

/** Whether a rename gives a profile the name only the Default goes by. */
const takesDefaultName = (target: EditorTarget, draft: EditorDraft) =>
  target.kind === 'profile' &&
  !target.isDefault &&
  draft.name !== target.profile.name &&
  isDefaultName(draft.name)

/**
 * Upload settings as one list: the Default first, then the saved profiles.
 * Every row says what uploads get in one line and opens the same editor.
 */
export function ProfileManager() {
  const { data, error } = useUploadProfiles()
  const refreshProfiles = useAccountRefresh(UPLOAD_PROFILES)
  const { settle, saveDefault } = useSaveDefaults()
  const summary = useSettingsSummary(data?.canShare)
  const editor = useEditor()
  // The row asked about stays while its dialog closes.
  const [deleting, setDeleting] = useState<SettingsRow | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  // A change made from a row's menu is on its way.
  const [busy, setBusy] = useState(false)
  const newProfile = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLUListElement>(null)

  const rows = data ? settingsRows(data) : []
  // The Default by that name alone is only edited: another profile's
  // settings are copied into it. A named default profile is swapped.
  const plain = rows.length > 0 && isPlainDefault(rows[0])

  useNewIntent('profile', () =>
    editor.show({ kind: 'new' }, newProfile.current)
  )
  useNewIntent(
    'default',
    () => editor.show(editorTarget(rows[0]), firstRow(list.current)),
    rows.length > 0
  )

  /** A profile's menu button, or New profile once the profile is gone. */
  const menuButton = (profileId: string) =>
    menuButtonIn(list.current, profileId) ?? newProfile.current

  // The profile whose menu button takes the focus back once a change from
  // its menu has settled: the buttons are off meanwhile, and in a swap the
  // row moves.
  const focusNext = useRef<string | null>(null)
  useEffect(() => {
    if (busy || !focusNext.current) return
    ;(
      menuButtonIn(list.current, focusNext.current) ?? newProfile.current
    )?.focus()
    focusNext.current = null
  }, [busy])

  const save = async (target: EditorTarget, draft: EditorDraft) => {
    if (takesDefaultName(target, draft)) throw new Error(DEFAULT_NAME_TAKEN)
    try {
      if (target.kind === 'new') {
        const made = await createUploadProfile(draft)
        toast({ title: `${made.name} saved` })
      } else if (target.kind === 'profile') {
        const saved = await saveUploadProfile(
          target.profile,
          draft.options,
          draft.name
        )
        toast({ title: `${saved.name} saved` })
      } else {
        // An Undo still offered for an earlier save could delete this one.
        dismissToast()
        await saveDefaultUploadSettings(
          // The profile as the editor opened it, so a change made elsewhere
          // since then is refused instead of written over.
          target.profile
            ? {
                profiles: [target.profile],
                defaultProfileId: target.profile.id,
              }
            : { profiles: data?.profiles ?? [], defaultProfileId: null },
          draft.options
        )
        toast({ title: 'Default saved' })
      }
    } catch (failure) {
      // What is saved may not be what the list shows any more.
      void refreshProfiles()
      throw failure
    }
    await settle()
    editor.setOpen(false)
  }

  /**
   * Makes a profile's settings what uploads use. Into the plain Default
   * they are copied, which Undo takes back; a default profile with a name
   * of its own hands over to the profile, or to none when unticked.
   */
  const makeDefault = async (row: SettingsRow, on: boolean) => {
    const profile = row.profile
    if (!profile || !data || busy) return
    focusNext.current = profile.id
    await whileBusy(setBusy, async () => {
      if (plain) {
        const saved = await saveDefault(data, profile.options, () => {}, {
          title: `Default now matches ${profile.name}`,
        })
        // What is saved may not be what the list shows any more.
        if (!saved) await refreshProfiles()
        return
      }
      try {
        await setDefaultProfile(on ? profile.id : null, SAVE_FAILED)
        toast({
          title: on
            ? `${profile.name} is now the default`
            : `${profile.name} is no longer the default`,
        })
      } catch (failure) {
        toastError(
          'Couldn’t change the default',
          errorMessage(failure, SAVE_FAILED)
        )
      }
      await settle()
    })
  }

  const remove = () => {
    const profile = deleting?.profile
    if (!profile || busy) return
    setDeleteError('')
    void whileBusy(setBusy, async () => {
      try {
        await deleteUploadProfile(profile.id)
        toast({ title: `${profile.name} deleted` })
        await settle()
        setConfirming(false)
      } catch (failure) {
        setDeleteError(errorMessage(failure, SAVE_FAILED))
      }
    })
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1.5">
          <h3 className={cardTitleClassName}>Upload profiles</h3>
          <p className="max-w-prose text-pretty text-sm leading-relaxed text-muted-foreground">
            Uploads use your Default unless you choose another profile.
          </p>
        </div>
        <Button
          ref={newProfile}
          variant="outline"
          className="shrink-0 self-start"
          onClick={(event) => editor.show({ kind: 'new' }, event.currentTarget)}
        >
          <Plus />
          New profile
        </Button>
      </div>
      <ErrorAlert error={error} />
      {!data && !error && (
        <p role="status" className="text-sm text-muted-foreground">
          Loading upload profiles…
        </p>
      )}
      {data && (
        <ul
          ref={list}
          className="divide-y overflow-hidden rounded-xl border bg-muted/30"
        >
          {rows.map((row) => (
            <ProfileRow
              key={row.key}
              row={row}
              summary={summary(row.settings)}
              disabled={busy}
              swaps={!plain}
              onOpen={(from) => editor.show(editorTarget(row), from)}
              onDefault={(on) => void makeDefault(row, on)}
              onDuplicate={(profile) =>
                editor.show(
                  { kind: 'new', copy: profile.options },
                  menuButton(profile.id)
                )
              }
              onDelete={() => {
                setDeleteError('')
                setDeleting(row)
                setConfirming(true)
              }}
            />
          ))}
        </ul>
      )}
      <ProfileEditor
        open={editor.open}
        target={editor.target}
        onOpenChange={editor.setOpen}
        onSave={save}
        onCloseAutoFocus={editor.onCloseAutoFocus}
      />
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Delete ${deleting?.profile?.name ?? ''}?`}
        description={
          deleting?.profile && data
            ? deleteConsequences({
                usedBy: deleting.profile.usedBy ?? [],
                isDefault: deleting.isDefault,
                account: accountSettings(data),
                canShare: data.canShare,
              }).join(' ')
            : ''
        }
        busy={busy}
        error={deleteError}
        confirmLabel="Delete"
        destructive
        onConfirm={remove}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (deleting?.profile) menuButton(deleting.profile.id)?.focus()
        }}
      />
    </div>
  )
}

/**
 * Each row opens the editor and says, under the name, what uploads get.
 * The plain Default can only be edited, so it has no menu.
 */
function ProfileRow({
  row,
  summary,
  disabled,
  swaps,
  onOpen,
  onDefault,
  onDuplicate,
  onDelete,
}: {
  row: SettingsRow
  summary: readonly string[]
  disabled: boolean
  /**
   * The default is a profile with a name of its own, so one profile is
   * ticked as it and another can take its place. Otherwise using a profile
   * as the default copies it, and nothing stays ticked.
   */
  swaps: boolean
  onOpen: (from: HTMLElement) => void
  onDefault: (on: boolean) => void
  onDuplicate: (profile: UploadProfileView) => void
  onDelete: () => void
}) {
  const { profile } = row
  return (
    <li className="flex items-center transition-colors hover:bg-muted/60">
      <button
        type="button"
        onClick={(event) => onOpen(event.currentTarget)}
        className="min-w-0 flex-1 px-4 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="flex items-center gap-2 text-sm font-semibold">
          <span className="min-w-0 break-words">{row.name}</span>
          {row.isDefault && row.name !== DEFAULT_PROFILE_NAME && (
            <Badge variant="outline" className="shrink-0">
              Default
            </Badge>
          )}
        </span>
        <MetaLine
          className="mt-1 text-xs leading-relaxed text-muted-foreground"
          items={summary.map((text) => ({ key: text, text }))}
        />
      </button>
      {profile && !isPlainDefault(row) && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="mr-2 shrink-0"
              aria-label={`More for ${row.name}`}
              data-profile={profile.id}
              disabled={disabled}
            >
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {swaps ? (
              <DropdownMenuCheckboxItem
                checked={row.isDefault}
                onCheckedChange={onDefault}
              >
                Use as default
              </DropdownMenuCheckboxItem>
            ) : (
              <DropdownMenuItem onSelect={() => onDefault(true)}>
                Use as default
              </DropdownMenuItem>
            )}
            {/* Inset only beside a tick, so the labels line up. */}
            <DropdownMenuItem
              inset={swaps}
              onSelect={() => onDuplicate(profile)}
            >
              Duplicate
            </DropdownMenuItem>
            <DropdownMenuItem inset={swaps} asChild>
              <a
                href={`/api/upload-profiles/${encodeURIComponent(profile.id)}/export`}
                download
              >
                Export to file
              </a>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              inset={swaps}
              className="text-destructive focus:bg-danger/10 focus:text-destructive"
              onSelect={onDelete}
            >
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </li>
  )
}
