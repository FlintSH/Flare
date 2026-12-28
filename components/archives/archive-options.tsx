import { useRef } from 'react'

import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu'
import {
  ChipWordingContext,
  DEFAULT_WORDING,
} from '@/components/upload/chip-wording'
import { FolderChip, ProfileChip } from '@/components/upload/option-chips'

import { ARCHIVE_PRIVATE_VALUE } from './archive-form-state'
import type { useArchiveForm } from './use-archive-form'

type ArchiveForm = ReturnType<typeof useArchiveForm>

/** The profile and folder for what Create or Extract archive makes. */
export function ArchiveOptionsRow({
  form,
  nest,
  publicNote,
  onChange,
  onFolderSaving,
}: {
  form: ArchiveForm
  /** New folders go inside the chosen one, so a path can be built. */
  nest?: boolean
  /** Shown when the chosen profile makes the output public. */
  publicNote: { title: string; text: string }
  onChange?: () => void
  onFolderSaving?: (saving: boolean) => void
}) {
  const { profile, destination, busy } = form
  const profileChip = useRef<HTMLButtonElement>(null)
  // Opening Manage profiles hands focus to that dialog; the closing menu
  // must not pull it back to the chip.
  const handingOff = useRef(false)
  return (
    <>
      <ChipWordingContext value={DEFAULT_WORDING}>
        <div
          role="group"
          aria-label="Archive options"
          className="flex min-w-0 flex-wrap items-center gap-2"
        >
          {profile.canManage && (
            <ProfileChip
              chipRef={profileChip}
              rows={profile.rows}
              value={profile.selectedId ?? ARCHIVE_PRIVATE_VALUE}
              onValueChange={(next) => {
                form.setProfileId(next === ARCHIVE_PRIVATE_VALUE ? null : next)
                onChange?.()
              }}
              chipValue={profile.chipValue}
              empty={!profile.selectedId}
              disabled={busy}
              onCloseAutoFocus={(event) => {
                if (!handingOff.current) return
                handingOff.current = false
                event.preventDefault()
              }}
            >
              {profile.data && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onSelect={() => {
                      handingOff.current = true
                      form.profiles.manage(profileChip.current)
                    }}
                  >
                    Manage profiles
                  </DropdownMenuItem>
                </>
              )}
            </ProfileChip>
          )}
          {form.canUseFolders && (
            <FolderChip
              folderId={destination.folderId}
              value={destination.label}
              picked={false}
              invalid={destination.unavailable}
              nest={nest}
              disabled={busy}
              saved="Unfiled"
              onChange={(next) => {
                form.setFolderId(next)
                onChange?.()
              }}
              onSaving={onFolderSaving}
            />
          )}
        </div>
      </ChipWordingContext>
      {profile.makesPublic && (
        <p className="rounded-lg border border-warning/30 bg-warning/5 p-3 text-sm leading-relaxed text-foreground">
          <strong className="font-semibold">{publicNote.title}</strong>{' '}
          {publicNote.text}
        </p>
      )}
    </>
  )
}

/** What stops the form, and what it is doing. */
export function ArchiveFormStatus({
  form,
  validationError,
  progress,
}: {
  form: ArchiveForm
  /** A validation problem alongside any request error. */
  validationError?: string | false
  /** What to say while the archive is worked on. */
  progress: string
}) {
  const { destination, profile, busy } = form
  const shown = [
    destination.missing &&
      'This folder is no longer available. Choose another destination.',
    profile.missing &&
      'Profile unavailable. Choose another profile or Private.',
    profile.error,
    validationError,
    form.error,
  ].filter(Boolean)
  if (!shown.length && !busy) return null
  return (
    <div className="space-y-2">
      {shown.map((problem) => (
        <p
          key={String(problem)}
          role="alert"
          className="text-sm text-destructive"
        >
          {problem}
        </p>
      ))}
      {busy && (
        <p role="status" className="text-sm text-muted-foreground">
          {progress} Keep this dialog open. This can take up to two minutes.
        </p>
      )}
    </div>
  )
}
