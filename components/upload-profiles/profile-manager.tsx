'use client'

import { type ReactNode, type Ref, useEffect, useRef, useState } from 'react'

import { AlertCircle, MoreHorizontal, Plus } from 'lucide-react'

import { MetaLine } from '@/components/shared/meta-line'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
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
import {
  useUploadAbilities,
  withoutMissingFolder,
} from '@/components/upload/use-upload-options'

import {
  defaultsWritten,
  setDefaultProfile,
  updateProfile,
} from '@/lib/client/profile'
import {
  DEFAULT_NAME_TAKEN,
  DEFAULT_PROFILE_NAME,
  createUploadProfile,
  deleteUploadProfile,
  isDefaultName,
  saveDefaultUploadSettings,
  saveUploadProfile,
} from '@/lib/client/upload-settings'
import { useRouter } from '@/lib/router/navigation'
import {
  type EffectiveUploadSettings,
  accountSettings,
  effectiveSettings,
  uploadSettingsParts,
} from '@/lib/uploads/choices'

import { useAccountRefresh } from '@/hooks/use-account-query'
import { useFolders } from '@/hooks/use-folders'
import { useNewIntent } from '@/hooks/use-new-intent'
import { usePermissions } from '@/hooks/use-permissions'
import { useTags } from '@/hooks/use-tags'
import { useToast } from '@/hooks/use-toast'

import {
  type EditorDraft,
  type EditorTarget,
  ProfileEditor,
} from './profile-editor'
import { UPLOAD_PROFILES, useUploadProfiles } from './profile-picker'
import {
  type AccountDefaults,
  DEFAULT_ROW,
  type SettingsRow,
  accountDefaultsBase,
  accountDefaultsOptions,
  accountDefaultsPatch,
  deleteConsequences,
  isPlainDefault,
  settingsRows,
} from './settings-list'

const SAVE_FAILED = 'Couldn’t save your changes. Try again.'

/**
 * Upload settings as one list: the Default first, then the saved profiles.
 * Every row says what uploads get in one line and opens the same editor.
 *
 * A role without upload profiles has the Default alone, which is then the
 * account's own settings: `account`, where the page has them.
 */
export function ProfileManager({
  account,
  onAccountSaved,
}: {
  /** The account's own upload defaults, on Profile. */
  account?: AccountDefaults
  /** They were saved: read the page's data again. */
  onAccountSaved?: () => void
}) {
  const { can } = usePermissions()
  if (can('uploadProfiles.manage')) return <Profiles />
  if (account && can('profile.update'))
    return <AccountDefault account={account} onSaved={onAccountSaved} />
  return null
}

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

/** What a row's editor opens on. */
function editorTarget(row: SettingsRow): EditorTarget {
  return !row.profile || isPlainDefault(row)
    ? { kind: 'default', profile: row.profile }
    : { kind: 'profile', profile: row.profile, isDefault: row.isDefault }
}

const failureMessage = (failure: unknown) =>
  failure instanceof Error ? failure.message : SAVE_FAILED

/** Runs `work` with the busy flag up, and takes it down however that ends. */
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

function Profiles() {
  const { data, error } = useUploadProfiles()
  const folders = useFolders()
  const { tags } = useTags()
  const { toast } = useToast()
  const router = useRouter()
  const refreshProfiles = useAccountRefresh(UPLOAD_PROFILES)
  const defaults = useSaveDefaults()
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

  // Shown everywhere once saved: this list, then the dashboard's paste card
  // and drop overlay, which have the saved settings from the layout.
  const settle = async () => {
    await refreshProfiles().catch(() => {})
    router.refresh()
  }

  const save = async (target: EditorTarget, draft: EditorDraft) => {
    if (takesDefaultName(target, draft)) throw new Error(DEFAULT_NAME_TAKEN)
    try {
      if (target.kind === 'new') {
        const made = await createUploadProfile(draft)
        toast({ title: `${made.name} saved` })
      } else if (target.kind === 'profile') {
        // An Undo offered for the Default before this stands down.
        if (target.isDefault) defaultsWritten.profile += 1
        const saved = await saveUploadProfile(
          target.profile,
          draft.options,
          draft.name
        )
        toast({ title: `${saved.name} saved` })
      } else if (target.kind === 'default') {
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
      void refreshProfiles().catch(() => {})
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
        const saved = await defaults.saveDefault(
          data,
          profile.options,
          () => {},
          { title: `Default now matches ${profile.name}` }
        )
        // What is saved may not be what the list shows any more.
        if (!saved) await refreshProfiles().catch(() => {})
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
        toast({
          title: 'Couldn’t change the default',
          description: failureMessage(failure),
          variant: 'destructive',
        })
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
        // Deleting the default clears it: an Undo offered for it before must
        // not bring the profile back (counted as it starts, like every write).
        if (deleting.isDefault) defaultsWritten.profile += 1
        await deleteUploadProfile(profile.id)
        toast({ title: `${profile.name} deleted` })
        await settle()
        setConfirming(false)
      } catch (failure) {
        setDeleteError(failureMessage(failure))
      }
    })
  }

  const summary = (settings: EffectiveUploadSettings) => {
    const shown = withoutMissingFolder(settings, folders)
    return uploadSettingsParts(shown, {
      canShare: data?.canShare,
      folderName: folders.folders.find(({ id }) => id === shown.folderId)?.name,
      tagName: (id) => tags.find((tag) => tag.id === id)?.name,
    })
  }

  return (
    <div className="space-y-4">
      <ListHeading
        title="Upload profiles"
        description="Uploads use your Default unless you choose another profile."
      >
        <Button
          ref={newProfile}
          variant="outline"
          className="shrink-0 self-start"
          onClick={(event) => editor.show({ kind: 'new' }, event.currentTarget)}
        >
          <Plus />
          New profile
        </Button>
      </ListHeading>
      {error && (
        <Alert variant="destructive">
          <AlertCircle aria-hidden="true" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {!data && !error && (
        <p role="status" className="text-sm text-muted-foreground">
          Loading upload profiles…
        </p>
      )}
      {data && (
        <SettingsList
          listRef={list}
          rows={rows}
          summary={summary}
          onOpen={(row, from) => editor.show(editorTarget(row), from)}
          menu={(row) =>
            // The plain Default is only edited: nothing to export or delete.
            row.profile &&
            !isPlainDefault(row) && (
              <RowMenu
                row={row}
                profileId={row.profile.id}
                disabled={busy}
                swaps={!plain}
                onDefault={(on) => void makeDefault(row, on)}
                onDuplicate={() => {
                  if (row.profile)
                    editor.show(
                      { kind: 'new', copy: row.profile.options },
                      menuButton(row.profile.id)
                    )
                }}
                onDelete={() => {
                  setDeleteError('')
                  setDeleting(row)
                  setConfirming(true)
                }}
              />
            )
          }
        />
      )}
      <ProfileEditor
        open={editor.open}
        target={editor.target}
        onOpenChange={editor.setOpen}
        onSave={save}
        onCloseAutoFocus={editor.onCloseAutoFocus}
      />
      <DeleteDialog
        open={confirming}
        name={deleting?.profile?.name ?? ''}
        lines={
          deleting?.profile && data
            ? deleteConsequences({
                usedBy: deleting.profile.usedBy ?? [],
                isDefault: deleting.isDefault,
                account: accountSettings(data),
                canShare: data.canShare,
              })
            : []
        }
        busy={busy}
        error={deleteError}
        onCancel={() => setConfirming(false)}
        onDelete={remove}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (deleting?.profile) menuButton(deleting.profile.id)?.focus()
        }}
      />
    </div>
  )
}

/**
 * The Default for a role that can edit its account but has no upload
 * profiles: the account's own settings, in the same row and editor.
 */
function AccountDefault({
  account,
  onSaved,
}: {
  account: AccountDefaults
  onSaved?: () => void
}) {
  const can = useUploadAbilities()
  const { toast } = useToast()
  const editor = useEditor()
  const list = useRef<HTMLUListElement>(null)
  useNewIntent('default', () =>
    editor.show({ kind: 'account', account }, firstRow(list.current))
  )
  const row: SettingsRow = {
    key: DEFAULT_ROW,
    profile: null,
    isDefault: true,
    name: DEFAULT_PROFILE_NAME,
    settings: effectiveSettings(
      accountDefaultsBase(account),
      accountDefaultsOptions(account)
    ),
  }
  return (
    <div className="space-y-4">
      <ListHeading title="Default upload settings" />
      <SettingsList
        listRef={list}
        rows={[row]}
        summary={(settings) =>
          uploadSettingsParts(settings, { canShare: can.share })
        }
        onOpen={(_row, from) => editor.show({ kind: 'account', account }, from)}
      />
      <ProfileEditor
        open={editor.open}
        target={editor.target}
        onOpenChange={editor.setOpen}
        onSave={async (_target, draft) => {
          const patch = accountDefaultsPatch(account, draft.options)
          if (patch) await updateProfile(patch, SAVE_FAILED)
          toast({ title: 'Default saved' })
          onSaved?.()
          editor.setOpen(false)
        }}
        onCloseAutoFocus={editor.onCloseAutoFocus}
      />
    </div>
  )
}

/** The list's title, with its action at the top right (below on phones). */
function ListHeading({
  title,
  description,
  children,
}: {
  title: string
  description?: string
  children?: ReactNode
}) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 space-y-1.5">
        <h3 className={cardTitleClassName}>{title}</h3>
        {description && (
          <p className="max-w-prose text-pretty text-sm leading-relaxed text-muted-foreground">
            {description}
          </p>
        )}
      </div>
      {children}
    </div>
  )
}

/**
 * The rows. Each is a button that opens the editor and says, under the
 * name, what uploads with these settings get; `menu` adds what else can be
 * done with a row.
 */
function SettingsList({
  listRef,
  rows,
  summary,
  onOpen,
  menu,
}: {
  listRef?: Ref<HTMLUListElement>
  rows: readonly SettingsRow[]
  summary: (settings: EffectiveUploadSettings) => string[]
  onOpen: (row: SettingsRow, from: HTMLElement) => void
  menu?: (row: SettingsRow) => ReactNode
}) {
  return (
    <ul
      ref={listRef}
      className="divide-y overflow-hidden rounded-xl border bg-muted/30"
    >
      {rows.map((row) => (
        <li
          key={row.key}
          className="flex items-center transition-colors hover:bg-muted/60"
        >
          <button
            type="button"
            onClick={(event) => onOpen(row, event.currentTarget)}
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
              items={summary(row.settings).map((text) => ({ key: text, text }))}
            />
          </button>
          {menu?.(row)}
        </li>
      ))}
    </ul>
  )
}

/** What else a profile's row offers: being the default, a file, deleting. */
function RowMenu({
  row,
  profileId,
  disabled,
  swaps,
  onDefault,
  onDuplicate,
  onDelete,
}: {
  row: SettingsRow
  profileId: string
  disabled: boolean
  /**
   * The default is a profile with a name of its own, so one profile is
   * ticked as it and another can take its place. Otherwise using a profile
   * as the default copies it, and nothing stays ticked.
   */
  swaps: boolean
  onDefault: (on: boolean) => void
  onDuplicate: () => void
  onDelete: () => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="mr-2 shrink-0"
          aria-label={`More for ${row.name}`}
          data-profile={profileId}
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
        <DropdownMenuItem inset={swaps} onSelect={onDuplicate}>
          Duplicate
        </DropdownMenuItem>
        <DropdownMenuItem inset={swaps} asChild>
          <a
            href={`/api/upload-profiles/${encodeURIComponent(profileId)}/export`}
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
  )
}

/** Asks before a profile is deleted, and says what that changes. */
function DeleteDialog({
  open,
  name,
  lines,
  busy,
  error,
  onCancel,
  onDelete,
  onCloseAutoFocus,
}: {
  open: boolean
  name: string
  lines: readonly string[]
  busy: boolean
  error: string
  onCancel: () => void
  onDelete: () => void
  onCloseAutoFocus: (event: Event) => void
}) {
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => !next && !busy && onCancel()}
    >
      <AlertDialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle className="break-words">
            Delete {name}?
          </AlertDialogTitle>
          <AlertDialogDescription>{lines.join(' ')}</AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <Button variant="destructive" disabled={busy} onClick={onDelete}>
            {busy ? 'Deleting…' : 'Delete'}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
