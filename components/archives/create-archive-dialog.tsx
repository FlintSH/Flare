'use client'

import { useRef, useState } from 'react'

import type { FileType } from '@/types/components/file'
import {
  Archive,
  CheckCircle2,
  ChevronRight,
  FolderOpen,
  Loader2,
} from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  ChipWordingContext,
  DEFAULT_WORDING,
} from '@/components/upload/chip-wording'
import { FolderChip, ProfileChip } from '@/components/upload/option-chips'

import { ARCHIVE_LIMITS, type ArchiveOutputFormat } from '@/lib/archives/shared'
import { apiRequest } from '@/lib/client/request'
import type { FolderView } from '@/lib/folders/constants'
import { UNFILED, libraryHref } from '@/lib/library/contract'
import { allows } from '@/lib/permissions/actions'
import Link from '@/lib/router/link'
import { formatBytes, formatFileSize } from '@/lib/utils'
import { scrollFadeRef } from '@/lib/utils/scroll-fade'

import { useFolders } from '@/hooks/use-folders'
import { usePermissions } from '@/hooks/use-permissions'
import { useRequestLifetime } from '@/hooks/use-request-lifetime'

import {
  ARCHIVE_PRIVATE_VALUE,
  archiveDestinationUnavailable,
  isStaleArchiveProfile,
} from './archive-form-state'
import { useArchiveProfile, useProfileManager } from './archive-profile'
import {
  ARCHIVE_REQUEST_FAILED,
  type ArchiveFileRef,
  archiveErrorMessage,
  archiveOutputName,
  archiveProfileRequest,
  archiveSelectionSize,
} from './archive-utils'

type CreateResult = { file: ArchiveFileRef; totalBytes: number }

function destinationView({
  folderId,
  canUseFolders,
  folders,
  loading,
  error,
}: {
  folderId: string | null
  canUseFolders: boolean
  folders: FolderView[]
  loading: boolean
  error: unknown
}) {
  const effectiveId = canUseFolders ? folderId : null
  const unavailable = archiveDestinationUnavailable(
    effectiveId,
    { loading, error, items: folders },
    canUseFolders
  )
  const selected = effectiveId
    ? folders.find((folder) => folder.id === effectiveId)
    : undefined
  const missing = !!effectiveId && !loading && !error && !selected
  const label = !effectiveId
    ? 'Unfiled'
    : selected
      ? selected.name
      : missing || error
        ? 'Folder unavailable'
        : 'Loading folder…'
  return { effectiveId, unavailable, missing, label }
}

export function CreateArchiveDialog({
  files,
  initialFolderId,
  onClose,
  onOpenArchive,
}: {
  files: FileType[]
  initialFolderId: string | null
  onClose: () => void
  onOpenArchive: (file: ArchiveFileRef) => void
}) {
  const { user } = usePermissions()
  const canUseFolders = allows(user, 'fileIntoFolder')
  const lifetime = useRequestLifetime()
  const {
    folders,
    loading,
    error: foldersError,
    reload,
    changed,
  } = useFolders()
  const [folderId, setFolderId] = useState<string | null>(() =>
    canUseFolders ? initialFolderId : null
  )
  const [format, setFormat] = useState<ArchiveOutputFormat>('zip')
  const [name, setName] = useState('Archive.zip')
  const [profileId, setProfileId] = useState<string | null>(null)
  const [profileRefreshKey, setProfileRefreshKey] = useState(0)
  const profile = useArchiveProfile(profileId, profileRefreshKey)
  const profiles = useProfileManager()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<CreateResult | null>(null)
  const { totalBytes, overLimit } = archiveSelectionSize(files)
  const destination = destinationView({
    folderId,
    canUseFolders,
    folders,
    loading,
    error: foldersError,
  })
  const canSubmit =
    !busy &&
    allows(user, 'createArchive') &&
    profile.ready &&
    !overLimit &&
    !destination.unavailable &&
    !!name.trim() &&
    !!files.length

  async function create(event: React.FormEvent) {
    event.preventDefault()
    const { signal } = lifetime.current
    if (signal.aborted || !canSubmit) return
    setBusy(true)
    setError('')
    try {
      const next = await apiRequest<CreateResult>('/api/files/archive', {
        body: {
          fileIds: files.map((file) => file.id),
          name: archiveOutputName(name, format),
          format,
          folderId: destination.effectiveId,
          ...archiveProfileRequest(profile.selectedId, profile.snapshot),
        },
        signal,
        fallback: ARCHIVE_REQUEST_FAILED,
      })
      if (!signal.aborted) {
        void changed()
        setResult(next)
      }
    } catch (cause) {
      if (!signal.aborted) {
        setError(archiveErrorMessage(cause))
        if (isStaleArchiveProfile(profile.selectedId, cause)) {
          setProfileRefreshKey((value) => value + 1)
        }
        void reload()
      }
    }
    if (!signal.aborted) setBusy(false)
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent
        showCloseButton={!busy}
        {...(!result && { 'aria-describedby': undefined })}
        onEscapeKeyDown={(event) => {
          if (busy) event.preventDefault()
        }}
        onPointerDownOutside={(event) => {
          if (busy) event.preventDefault()
        }}
      >
        {result ? (
          <CreateDone
            file={result.file}
            withProfile={!!profile.selectedId}
            onClose={onClose}
            onOpenArchive={onOpenArchive}
          />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Create archive</DialogTitle>
            </DialogHeader>
            <form onSubmit={create} className="space-y-5" aria-busy={busy}>
              <SelectedFiles files={files} totalBytes={totalBytes} />
              <NameAndFormat
                name={name}
                onNameChange={setName}
                format={format}
                onFormatChange={setFormat}
                busy={busy}
              />
              {(profile.canManage || canUseFolders) && (
                <ArchiveOptionsRow
                  profile={profile}
                  canUseFolders={canUseFolders}
                  folderId={destination.effectiveId}
                  folderValue={destination.label}
                  folderInvalid={destination.unavailable}
                  disabled={busy}
                  onProfileChange={(next) => {
                    setProfileId(next)
                    setError('')
                  }}
                  onFolderChange={(next) => {
                    setFolderId(next)
                    setError('')
                  }}
                  onManageProfiles={profiles.manage}
                />
              )}
              {profile.makesPublic && (
                <p className="rounded-lg border border-warning/30 bg-warning/5 p-3 text-sm leading-relaxed text-foreground">
                  <strong className="font-semibold">
                    This archive will be public.
                  </strong>{' '}
                  Anyone with the link can open its contents, including private
                  or password-protected files.
                </p>
              )}
              <CreateStatus
                folderMissing={destination.missing}
                profileMissing={profile.missing}
                profileError={profile.error}
                overLimit={overLimit}
                error={error}
                busy={busy}
              />
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={onClose}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={!canSubmit}>
                  {busy && (
                    <Loader2
                      className="mr-2 h-4 w-4 animate-spin"
                      aria-hidden="true"
                    />
                  )}
                  Create archive
                </Button>
              </DialogFooter>
            </form>
            {profiles.dialog}
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

function ArchiveOptionsRow({
  profile,
  canUseFolders,
  folderId,
  folderValue,
  folderInvalid,
  disabled,
  onProfileChange,
  onFolderChange,
  onManageProfiles,
}: {
  profile: ReturnType<typeof useArchiveProfile>
  canUseFolders: boolean
  folderId: string | null
  folderValue: string
  folderInvalid: boolean
  disabled: boolean
  onProfileChange: (value: string | null) => void
  onFolderChange: (value: string | null) => void
  onManageProfiles: (from: HTMLElement | null) => void
}) {
  const profileChip = useRef<HTMLButtonElement>(null)
  // Opening Manage profiles hands focus to that dialog; the closing menu
  // must not pull it back to the chip.
  const handingOff = useRef(false)
  return (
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
            onValueChange={(next) =>
              onProfileChange(next === ARCHIVE_PRIVATE_VALUE ? null : next)
            }
            chipValue={profile.chipValue}
            empty={!profile.selectedId}
            label="Private"
            disabled={disabled}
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
                    onManageProfiles(profileChip.current)
                  }}
                >
                  Manage profiles
                </DropdownMenuItem>
              </>
            )}
          </ProfileChip>
        )}
        {canUseFolders && (
          <FolderChip
            folderId={folderId}
            value={folderValue}
            picked={false}
            invalid={folderInvalid}
            disabled={disabled}
            saved="Unfiled"
            onChange={onFolderChange}
          />
        )}
      </div>
    </ChipWordingContext>
  )
}

function CreateDone({
  file,
  withProfile,
  onClose,
  onOpenArchive,
}: {
  file: ArchiveFileRef
  withProfile: boolean
  onClose: () => void
  onOpenArchive: (file: ArchiveFileRef) => void
}) {
  return (
    <>
      <DialogHeader>
        <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-primary/10 text-primary sm:mx-0">
          <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
        </span>
        <DialogTitle>Archive created</DialogTitle>
        <DialogDescription className="break-words">
          <span className="font-medium text-foreground">{file.name}</span> is
          saved
          {withProfile
            ? ' with your upload profile’s settings'
            : ' as a private file'}
          .
        </DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button type="button" variant="outline" asChild>
          <Link
            href={libraryHref({
              folder: file.folderId || UNFILED,
            })}
            onClick={onClose}
          >
            <FolderOpen className="mr-2 h-4 w-4" aria-hidden="true" />
            Open folder
          </Link>
        </Button>
        <Button
          type="button"
          onClick={() => {
            onClose()
            onOpenArchive(file)
          }}
        >
          <Archive className="mr-2 h-4 w-4" aria-hidden="true" />
          Open archive
        </Button>
      </DialogFooter>
    </>
  )
}

function SelectedFiles({
  files,
  totalBytes,
}: {
  files: FileType[]
  totalBytes: number
}) {
  return (
    <details className="group rounded-xl border bg-muted/30 px-3 py-2.5 text-sm">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 font-semibold tabular-nums [&::-webkit-details-marker]:hidden">
        <span className="flex items-center gap-1.5">
          <ChevronRight
            className="h-4 w-4 text-muted-foreground transition-transform group-open:rotate-90"
            aria-hidden="true"
          />
          Selected files ({files.length})
        </span>
        <span className="shrink-0 text-xs font-normal tabular-nums text-muted-foreground">
          {formatBytes(totalBytes)}
        </span>
      </summary>
      <ul
        ref={scrollFadeRef}
        className="scroll-fade mt-2.5 max-h-36 space-y-2 overflow-y-auto overscroll-contain border-t border-border/60 pt-2.5"
        aria-label="Selected archive files"
      >
        {files.map((file) => (
          <li key={file.id} className="flex items-start justify-between gap-3">
            <span className="min-w-0 break-words">{file.name}</span>
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
              {formatFileSize(file.size)}
            </span>
          </li>
        ))}
      </ul>
    </details>
  )
}

function NameAndFormat({
  name,
  onNameChange,
  format,
  onFormatChange,
  busy,
}: {
  name: string
  onNameChange: (update: string | ((current: string) => string)) => void
  format: ArchiveOutputFormat
  onFormatChange: (format: ArchiveOutputFormat) => void
  busy: boolean
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_8rem]">
      <div className="space-y-2">
        <Label htmlFor="archive-create-name">Archive name</Label>
        <Input
          id="archive-create-name"
          value={name}
          onChange={(event) => onNameChange(event.target.value)}
          maxLength={160}
          disabled={busy}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="archive-create-format">Format</Label>
        <Select
          value={format}
          onValueChange={(value: ArchiveOutputFormat) => {
            onFormatChange(value)
            onNameChange((current) => archiveOutputName(current, value))
          }}
          disabled={busy}
        >
          <SelectTrigger id="archive-create-format">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="zip">ZIP</SelectItem>
            <SelectItem value="tar.gz">TAR.GZ</SelectItem>
          </SelectContent>
        </Select>
      </div>
    </div>
  )
}

function CreateStatus({
  folderMissing,
  profileMissing,
  profileError,
  overLimit,
  error,
  busy,
}: {
  folderMissing: boolean
  profileMissing: boolean
  profileError: string
  overLimit: boolean
  error: string
  busy: boolean
}) {
  if (
    !folderMissing &&
    !profileMissing &&
    !profileError &&
    !overLimit &&
    !error &&
    !busy
  )
    return null
  return (
    <div className="space-y-2">
      {folderMissing && (
        <p role="alert" className="text-sm text-destructive">
          This folder is no longer available. Choose another destination.
        </p>
      )}
      {profileMissing && (
        <p role="alert" className="text-sm text-destructive">
          Profile unavailable. Choose another profile or Private.
        </p>
      )}
      {profileError && (
        <p role="alert" className="text-sm text-destructive">
          {profileError}
        </p>
      )}
      {overLimit && (
        <p role="alert" className="text-sm text-destructive">
          Choose up to {ARCHIVE_LIMITS.selectedFiles} files, no larger than 256
          MiB each and 512 MiB in total.
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {busy && (
        <p role="status" className="text-sm text-muted-foreground">
          Creating archive… Keep this dialog open. This can take up to two
          minutes.
        </p>
      )}
    </div>
  )
}
