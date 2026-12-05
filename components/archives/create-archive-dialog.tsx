'use client'

import { useState } from 'react'

import Link from 'next/link'

import type { FileType } from '@/types/components/file'
import {
  AlertCircle,
  Archive,
  CheckCircle2,
  FolderOpen,
  Loader2,
  Lock,
} from 'lucide-react'

import { Alert, AlertDescription } from '@/components/ui/alert'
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { ProfilePicker } from '@/components/upload-profiles/profile-picker'

import { ARCHIVE_LIMITS, type ArchiveOutputFormat } from '@/lib/archives/shared'
import { apiRequest } from '@/lib/client/request'
import { UNFILED, libraryHref } from '@/lib/library/contract'
import { allows } from '@/lib/permissions/actions'
import { formatBytes, formatFileSize } from '@/lib/utils'
import { scrollFadeRef } from '@/lib/utils/scroll-fade'

import { useFolders } from '@/hooks/use-folders'
import { usePermissions } from '@/hooks/use-permissions'
import { useRequestLifetime } from '@/hooks/use-request-lifetime'

import { ArchiveDestination } from './archive-destination'
import {
  archiveDestinationUnavailable,
  archiveProfileReady,
  isStaleArchiveProfile,
} from './archive-form-state'
import {
  ARCHIVE_FORM_DIALOG_CLASS,
  ARCHIVE_REQUEST_FAILED,
  type ArchiveFileRef,
  type ArchiveProfileSnapshot,
  archiveErrorMessage,
  archiveOutputName,
  archiveProfileRequest,
  archiveSelectionSize,
} from './archive-utils'

type CreateResult = { file: ArchiveFileRef; totalBytes: number }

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
  const [profileSnapshot, setProfileSnapshot] =
    useState<ArchiveProfileSnapshot | null>(null)
  const [profileRefreshKey, setProfileRefreshKey] = useState(0)
  const profileReady = archiveProfileReady(profileId, profileSnapshot)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<CreateResult | null>(null)
  const { totalBytes, overLimit } = archiveSelectionSize(files)
  const destinationUnavailable = archiveDestinationUnavailable(
    folderId,
    { loading, error: foldersError, items: folders },
    canUseFolders
  )
  const allowed = allows(user, 'createArchive')

  const ready =
    !busy && allowed && profileReady && !overLimit && !destinationUnavailable
  const canSubmit = ready && !!name.trim() && !!files.length

  async function create(event: React.FormEvent) {
    event.preventDefault()
    const { signal } = lifetime.current
    if (signal.aborted || !ready) return
    setBusy(true)
    setError('')
    try {
      const next = await apiRequest<CreateResult>('/api/files/archive', {
        body: {
          fileIds: files.map((file) => file.id),
          name: archiveOutputName(name, format),
          format,
          folderId,
          ...archiveProfileRequest(profileId, profileSnapshot),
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
        if (isStaleArchiveProfile(profileId, cause)) {
          setProfileSnapshot(null)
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
        className={result ? undefined : ARCHIVE_FORM_DIALOG_CLASS}
        showCloseButton={!busy}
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
            withProfile={!!profileId}
            onClose={onClose}
            onOpenArchive={onOpenArchive}
          />
        ) : (
          <>
            <DialogHeader className="shrink-0">
              <DialogTitle>Create archive</DialogTitle>
              <DialogDescription>
                Save {files.length} selected{' '}
                {files.length === 1 ? 'file' : 'files'} (
                {formatBytes(totalBytes)}) together in your account.
              </DialogDescription>
            </DialogHeader>
            <form
              onSubmit={create}
              className="flex min-h-0 flex-1 flex-col"
              aria-busy={busy}
            >
              <div
                ref={scrollFadeRef}
                className="scroll-fade scroll-fade-tall -ml-1 min-h-0 space-y-5 overflow-y-auto pl-1 pr-1"
              >
                <SelectedFiles files={files} />
                <NameAndFormat
                  name={name}
                  onNameChange={setName}
                  format={format}
                  onFormatChange={setFormat}
                  busy={busy}
                />
                <ArchiveDestination
                  value={folderId}
                  onChange={setFolderId}
                  disabled={busy}
                  allowFolders={canUseFolders}
                />
                <ProfilePicker
                  value={profileId}
                  onChange={(value) => {
                    setProfileId(value)
                    setProfileSnapshot(null)
                  }}
                  refreshKey={profileRefreshKey}
                  onSnapshotChange={setProfileSnapshot}
                  disabled={busy}
                />
                <Alert variant="info" role="status">
                  <Lock aria-hidden="true" />
                  <AlertDescription>
                    Your archive uses the settings shown above. Original files
                    stay unchanged. No file password is inherited.
                  </AlertDescription>
                </Alert>
              </div>
              {/* Outside the scrolling fields, so they show wherever the
                  fields are scrolled to. */}
              <CreateStatus overLimit={overLimit} error={error} busy={busy} />
              {/* A margin, not padding, so the divider ends with the fields
                  above it (the body keeps a 4px gutter on the right). */}
              <DialogFooter className="mr-1 mt-4 shrink-0 border-t pt-4">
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
          </>
        )}
      </DialogContent>
    </Dialog>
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
          saved in your account
          {withProfile
            ? ' using your selected upload profile'
            : ' as a private file'}
          . Your original files are unchanged.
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

function SelectedFiles({ files }: { files: FileType[] }) {
  return (
    <details className="rounded-xl border bg-muted/30 p-3 text-sm">
      <summary className="cursor-pointer font-medium">
        Selected files ({files.length})
      </summary>
      <ul
        ref={scrollFadeRef}
        className="scroll-fade mt-3 max-h-36 space-y-2 overflow-y-auto overscroll-contain"
        aria-label="Selected archive files"
      >
        {files.map((file) => (
          <li key={file.id} className="flex items-start justify-between gap-3">
            <span className="min-w-0 break-words">{file.name}</span>
            <span className="shrink-0 text-xs text-muted-foreground">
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
          required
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
      <p className="text-pretty text-xs text-muted-foreground sm:col-span-2">
        ZIP works with most devices. TAR.GZ is useful for Unix tools and project
        bundles.
      </p>
    </div>
  )
}

function CreateStatus({
  overLimit,
  error,
  busy,
}: {
  overLimit: boolean
  error: string
  busy: boolean
}) {
  if (!overLimit && !error && !busy) return null
  return (
    <div className="mr-1 mt-4 shrink-0 space-y-3">
      {overLimit && (
        <p role="alert" className="text-sm text-destructive">
          Choose up to {ARCHIVE_LIMITS.selectedFiles} files, no larger than 256
          MiB each and 512 MiB in total.
        </p>
      )}
      {error && (
        <Alert variant="destructive">
          <AlertCircle aria-hidden="true" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {busy && (
        <p role="status" className="text-sm text-muted-foreground">
          Creating archive… This can take up to two minutes. Keep this dialog
          open.
        </p>
      )}
    </div>
  )
}
