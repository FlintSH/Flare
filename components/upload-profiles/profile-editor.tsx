'use client'

import { useId, useRef, useState } from 'react'

import { Upload } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  UploadSettingsEditor,
  type UploadSettingsValue,
} from '@/components/upload/upload-settings-editor'

import { DEFAULT_PROFILE_NAME } from '@/lib/client/upload-settings'
import { type UploadSettingsOptions, sameSettings } from '@/lib/uploads/choices'
import {
  PROFILE_NAME_MAX_LENGTH,
  RECIPE_MAX_BYTES,
  type UploadProfileView,
} from '@/lib/uploads/defaults'

import { useFolders } from '@/hooks/use-folders'
import { useTags } from '@/hooks/use-tags'

import {
  ACCOUNT_SETTINGS,
  type AccountDefaults,
  accountDefaultsBase,
  accountDefaultsOptions,
  namesInWords,
  profileFromFile,
} from './settings-list'

/** What the editor is open on. */
export type EditorTarget =
  /** A profile that doesn't exist yet. */
  | { kind: 'new'; copy?: UploadSettingsOptions }
  /** A profile under its own name; `isDefault` when uploads use it. */
  | { kind: 'profile'; profile: UploadProfileView; isDefault: boolean }
  /** The Default: the profile that holds it, or none when saving makes it. */
  | { kind: 'default'; profile: UploadProfileView | null }
  /** The Default of a role without upload profiles: the account's own. */
  | { kind: 'account'; account: AccountDefaults }

export type EditorDraft = { name: string; options: UploadSettingsOptions }

/** Said under the title wherever the Default is being changed. */
const DEFAULT_USE =
  'Uploads, pastes and tools without their own settings use it.'

/**
 * The one editor every row of the list opens: the name, for a profile, and
 * the Upload page's chips. Nothing is saved until Save, which hands the
 * draft to `onSave`; a refusal is shown here and the editor stays open.
 */
export function ProfileEditor({
  open,
  target,
  onOpenChange,
  onSave,
  onCloseAutoFocus,
}: {
  open: boolean
  /** Kept while the dialog closes, so it leaves as it was. */
  target: EditorTarget | null
  onOpenChange: (open: boolean) => void
  onSave: (target: EditorTarget, draft: EditorDraft) => Promise<void>
  onCloseAutoFocus?: (event: Event) => void
}) {
  const [busy, setBusy] = useState(false)
  const described = !!target && !!editorDescription(target)
  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      {target && (
        <DialogContent
          showCloseButton={!busy}
          {...(!described && { 'aria-describedby': undefined })}
          onOpenAutoFocus={(event) => {
            // A new profile starts at its name. Anything else starts at the
            // dialog, so a phone doesn't open its keyboard over the chips.
            if (target.kind === 'new') return
            event.preventDefault()
            ;(event.target as HTMLElement | null)?.focus()
          }}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          <EditorBody
            target={target}
            busy={busy}
            onBusyChange={setBusy}
            onSave={onSave}
            onCancel={() => onOpenChange(false)}
          />
        </DialogContent>
      )}
    </Dialog>
  )
}

function editorTitle(target: EditorTarget) {
  if (target.kind === 'new')
    return target.copy ? 'Duplicate profile' : 'New profile'
  return target.kind === 'profile' ? 'Edit profile' : DEFAULT_PROFILE_NAME
}

function editorDescription(target: EditorTarget) {
  if (target.kind === 'new') return null
  if (target.kind === 'profile')
    return target.isDefault ? `Your Default. ${DEFAULT_USE}` : null
  return DEFAULT_USE
}

/** What the editor opens with: the name and the settings saved now. */
function savedDraft(target: EditorTarget): EditorDraft {
  if (target.kind === 'account')
    return { name: '', options: accountDefaultsOptions(target.account) }
  if (target.kind === 'new') return { name: '', options: target.copy ?? {} }
  return {
    name: target.kind === 'profile' ? target.profile.name : '',
    options: target.profile?.options ?? {},
  }
}

/** Whether the editor is on the Default, whichever profile holds it. */
const isDefaultTarget = (target: EditorTarget) =>
  target.kind === 'default' ||
  target.kind === 'account' ||
  (target.kind === 'profile' && target.isDefault)

function EditorBody({
  target,
  busy,
  onBusyChange,
  onSave,
  onCancel,
}: {
  target: EditorTarget
  busy: boolean
  onBusyChange: (busy: boolean) => void
  onSave: (target: EditorTarget, draft: EditorDraft) => Promise<void>
  onCancel: () => void
}) {
  const [saved] = useState(() => savedDraft(target))
  const [name, setName] = useState(saved.name)
  const [value, setValue] = useState<UploadSettingsValue>({
    options: saved.options,
  })
  const [message, setMessage] = useState('')
  // What an imported file held that this account doesn't have.
  const [leftOut, setLeftOut] = useState('')
  const named = target.kind === 'new' || target.kind === 'profile'
  const changed =
    name.trim() !== saved.name || !sameSettings(value.options, saved.options)
  const canSave =
    (!named || !!name.trim()) && (target.kind === 'new' || changed)
  const description = editorDescription(target)

  const save = async () => {
    if (!canSave || busy) return
    onBusyChange(true)
    setMessage('')
    try {
      await onSave(target, { name: name.trim(), options: value.options })
    } catch (failure) {
      setMessage(
        failure instanceof Error
          ? failure.message
          : 'Couldn’t save the profile. Try again.'
      )
    }
    onBusyChange(false)
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{editorTitle(target)}</DialogTitle>
        {description && <DialogDescription>{description}</DialogDescription>}
      </DialogHeader>
      {named && (
        <NameField
          value={name}
          onChange={setName}
          onEnter={() => void save()}
          readOnly={busy}
        />
      )}
      <div className="space-y-2">
        <SettingsChips
          target={target}
          value={value}
          onChange={setValue}
          disabled={busy}
        />
        <EditorNotes target={target} leftOut={leftOut} />
      </div>
      {message && (
        <p role="alert" className="text-sm text-destructive">
          {message}
        </p>
      )}
      <DialogFooter className="sm:items-center">
        {target.kind === 'new' && !target.copy && (
          <ImportFromFile
            disabled={busy}
            onRead={(read) => {
              setMessage('')
              setName(read.name)
              setValue({ options: read.options })
              setLeftOut(read.left ?? '')
            }}
            onUnreadable={() => {
              setLeftOut('')
              setMessage(
                `Choose an exported profile JSON file up to ${RECIPE_MAX_BYTES / 1024} KiB.`
              )
            }}
          />
        )}
        <Button variant="outline" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button disabled={busy || !canSave} onClick={() => void save()}>
          {busy ? 'Saving…' : 'Save'}
        </Button>
      </DialogFooter>
    </>
  )
}

/** A profile's name. Enter saves. */
function NameField({
  value,
  onChange,
  onEnter,
  readOnly,
}: {
  value: string
  onChange: (name: string) => void
  onEnter: () => void
  readOnly: boolean
}) {
  const id = useId()
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>Name</Label>
      <Input
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
          event.preventDefault()
          onEnter()
        }}
        maxLength={PROFILE_NAME_MAX_LENGTH}
        autoComplete="off"
        enterKeyHint="done"
        readOnly={readOnly}
      />
    </div>
  )
}

/**
 * The chips for what the editor is on. The Default is not set over
 * anything a person can see, so its chips offer no way back to an
 * inherited value; the account's own Default has only what the account
 * holds.
 */
function SettingsChips({
  target,
  value,
  onChange,
  disabled,
}: {
  target: EditorTarget
  value: UploadSettingsValue
  onChange: (value: UploadSettingsValue) => void
  disabled: boolean
}) {
  if (target.kind === 'account')
    return (
      <UploadSettingsEditor
        value={value}
        onChange={onChange}
        disabled={disabled}
        base={accountDefaultsBase(target.account)}
        only={ACCOUNT_SETTINGS}
        inherits={false}
      />
    )
  return (
    <UploadSettingsEditor
      value={value}
      onChange={onChange}
      disabled={disabled}
      inherits={!isDefaultTarget(target)}
    />
  )
}

/** What the editor says under the chips, when there is something to say. */
function EditorNotes({
  target,
  leftOut,
}: {
  target: EditorTarget
  /** What an imported file held that this account doesn't have. */
  leftOut: string
}) {
  const usedBy = target.kind === 'profile' ? (target.profile.usedBy ?? []) : []
  return (
    <>
      {leftOut && (
        <p role="status" className="text-sm text-muted-foreground">
          {leftOut}
        </p>
      )}
      {usedBy.length > 0 && (
        <p className="text-pretty text-sm text-muted-foreground">
          Used by {namesInWords(usedBy.map((use) => use.name))}.
        </p>
      )}
      {target.kind === 'account' && (
        <p className="text-pretty text-sm text-muted-foreground">
          Other settings need the “Manage upload profiles” permission.
        </p>
      )}
    </>
  )
}

async function readProfile(file: File) {
  const { uploadRecipeSchema } = await import('@/lib/uploads/schema')
  return uploadRecipeSchema.parse(JSON.parse(await file.text())).profile
}

/**
 * Fills a new profile from a file made by Export to file. Nothing is saved:
 * the name and the chips show what was read, to check before Save.
 */
function ImportFromFile({
  disabled,
  onRead,
  onUnreadable,
}: {
  disabled: boolean
  onRead: (read: ReturnType<typeof profileFromFile>) => void
  onUnreadable: () => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const tags = useTags()
  const folders = useFolders()
  // An unreadable file, bad JSON and a wrong version say the same thing.
  // Showing what was read is inside the catch too, so nothing it throws
  // goes unhandled.
  const read = async (file: File) => {
    try {
      onRead(
        profileFromFile(await readProfile(file), {
          // A list that hasn't loaded can't say what is missing.
          tagIds:
            tags.loading || tags.error ? null : tags.tags.map(({ id }) => id),
          folderIds:
            folders.loading || folders.error
              ? null
              : folders.folders.map(({ id }) => id),
        })
      )
    } catch {
      onUnreadable()
    }
  }
  return (
    <>
      <input
        ref={input}
        type="file"
        accept="application/json,.json"
        className="hidden"
        aria-label="Import a profile from a file"
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (!file) return
          if (file.size > RECIPE_MAX_BYTES) return onUnreadable()
          void read(file)
        }}
      />
      <Button
        variant="ghost"
        className="sm:mr-auto"
        disabled={disabled}
        onClick={() => input.current?.click()}
      >
        <Upload />
        Import from file
      </Button>
    </>
  )
}
