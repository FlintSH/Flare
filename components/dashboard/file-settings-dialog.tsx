'use client'

import { useId, useRef, useState } from 'react'

import {
  type StoredFileAccess,
  fileAccess,
} from '@/components/dashboard/user-list-utils'
import { keepForInlineEditor } from '@/components/file/sheet/row-helpers'
import { AccessSegments, PasswordRow, Row } from '@/components/file/sheet/rows'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

import type { AccountFile, FileSettings } from '@/lib/files/manage'

interface FileSettingsDialogProps {
  file: AccountFile | null
  isOpen: boolean
  onClose: () => void
  /**
   * Saves one change and says `done` once it has. Answers with the file's
   * access as stored then, or nothing when it didn't save.
   */
  onSave: (
    changes: FileSettings,
    done: string
  ) => Promise<StoredFileAccess | undefined>
}

/**
 * Another account's file, with the rows its owner sees in the file sheet
 * (Access and Password): the sheet's own rows and controls, so the words and
 * the behavior are the same. Each change saves at once. Moderation has no
 * expiry of its own, so there is no Expires row, and nothing here shows what
 * the file holds.
 */
export function FileSettingsDialog({
  file,
  isOpen,
  onClose,
  onSave,
}: FileSettingsDialogProps) {
  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent
        // Esc in the password field closes that field, not the dialog.
        onEscapeKeyDown={(event) => {
          if (keepForInlineEditor(event)) event.preventDefault()
        }}
      >
        <DialogHeader>
          <DialogTitle>File settings</DialogTitle>
          <DialogDescription className="break-words font-medium">
            {file?.name}
          </DialogDescription>
        </DialogHeader>
        {/* Mounted only while the dialog is open, so each opening starts
            from the file. */}
        {file && <FileSettingsRows key={file.id} file={file} onSave={onSave} />}
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// A little narrower on a phone, where the dialog has less room than the file
// sheet: Public and Private still sit side by side.
const rowClassName =
  'grid-cols-[5rem_minmax(0,1fr)] px-3 sm:grid-cols-[5.5rem_minmax(0,1fr)] sm:px-4'

function FileSettingsRows({
  file,
  onSave,
}: Pick<FileSettingsDialogProps, 'onSave'> & { file: AccountFile }) {
  // What the list said, then what each save answers with.
  const [access, setAccess] = useState(() => fileAccess(file))
  const [busy, setBusy] = useState<'visibility' | 'password' | null>(null)
  const running = useRef(false)
  const unknownId = useId()

  /** Saves one change, `key` busy while it runs; true once it saved. */
  async function save(
    key: 'visibility' | 'password',
    changes: FileSettings,
    done: string
  ) {
    // A ref as well as the state: two clicks in one frame both see `busy`
    // unset, but not this.
    if (running.current) return false
    running.current = true
    setBusy(key)
    const saved = await onSave(changes, done)
    if (saved) setAccess(saved)
    running.current = false
    setBusy(null)
    return Boolean(saved)
  }

  return (
    <dl className="divide-y divide-border/60 rounded-xl border border-border/60">
      <Row label="Access" busy={busy === 'visibility'} className={rowClassName}>
        <AccessSegments
          value={access.visibility}
          disabled={!!busy}
          describedBy={access.visibility === null ? unknownId : undefined}
          onChange={(visibility) =>
            void save(
              'visibility',
              { visibility },
              visibility === 'PUBLIC' ? 'Now public' : 'Now private'
            )
          }
        />
        {access.visibility === null && (
          <p id={unknownId} className="mt-1.5 text-xs text-muted-foreground">
            Access is hidden for password-protected files.
          </p>
        )}
      </Row>
      <PasswordRow
        visibility={access.visibility}
        hasPassword={access.hasPassword}
        saving={busy === 'password'}
        locked={!!busy}
        onSet={(password) => save('password', { password }, 'Password set')}
        onRemove={() =>
          void save('password', { password: null }, 'Password removed')
        }
        className={rowClassName}
      />
    </dl>
  )
}
