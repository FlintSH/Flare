'use client'

import { useEffect, useRef, useState } from 'react'

import Link from 'next/link'

import {
  ArrowLeft,
  CheckCircle2,
  FolderOpen,
  Loader2,
  Lock,
} from 'lucide-react'

import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

import { type ArchiveManifest, archiveBasename } from '@/lib/archives/shared'
import { apiRequest } from '@/lib/client/request'
import { folderPath } from '@/lib/folders/navigation'
import { FOLDER_NAME_MAX_LENGTH } from '@/lib/folders/schema'
import { libraryHref } from '@/lib/library/contract'
import { allows } from '@/lib/permissions/actions'
import { formatBytes } from '@/lib/utils'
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
import { ArchiveProfile, useProfileManager } from './archive-profile'
import {
  ARCHIVE_REQUEST_FAILED,
  type ArchiveFileRef,
  type ArchiveProfileSnapshot,
  archiveErrorMessage,
  archiveProfileRequest,
} from './archive-utils'

type ExtractResult = {
  folderId: string
  fileCount: number
  totalBytes: number
}

export function ArchiveExtractForm({
  file,
  manifest,
  onBack,
  onClose,
  onBusyChange,
}: {
  file: ArchiveFileRef
  manifest: ArchiveManifest
  onBack: () => void
  onClose: () => void
  onBusyChange: (busy: boolean) => void
}) {
  const { user } = usePermissions()
  const lifetime = useRequestLifetime()
  const {
    folders,
    loading,
    error: foldersError,
    reload,
    changed,
  } = useFolders()
  const [folderId, setFolderId] = useState<string | null>(file.folderId ?? null)
  const [name, setName] = useState(() =>
    archiveBasename(file.name).slice(0, 80)
  )
  const [profileId, setProfileId] = useState<string | null>(null)
  const [profileSnapshot, setProfileSnapshot] =
    useState<ArchiveProfileSnapshot | null>(null)
  const [profileRefreshKey, setProfileRefreshKey] = useState(0)
  const profileReady = archiveProfileReady(profileId, profileSnapshot)
  const profiles = useProfileManager()
  // What the destination list is doing with a new folder, which Extract
  // files waits for.
  const [newFolder, setNewFolder] = useState<'idle' | 'naming' | 'saving'>(
    'idle'
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<ExtractResult | null>(null)
  const destinationUnavailable = archiveDestinationUnavailable(folderId, {
    loading,
    error: foldersError,
    items: folders,
  })
  const allowed = allows(user, 'extractArchive')

  const ready =
    !busy &&
    allowed &&
    profileReady &&
    !destinationUnavailable &&
    newFolder === 'idle'
  const canSubmit = ready && !!name.trim() && !!manifest.entries.length
  const locked = busy || newFolder === 'saving'

  // Clear the dialog's busy lock if this form unmounts while extracting or
  // while a new destination folder is saving.
  const reportBusy = useRef(onBusyChange)
  useEffect(() => {
    reportBusy.current = onBusyChange
  })
  useEffect(() => () => reportBusy.current(false), [])

  async function extract(event: React.FormEvent) {
    event.preventDefault()
    const { signal } = lifetime.current
    if (signal.aborted || !canSubmit) return
    setBusy(true)
    onBusyChange(true)
    setError('')
    try {
      const next = await apiRequest<ExtractResult>(
        `/api/files/${encodeURIComponent(file.id)}/archive/extract`,
        {
          body: {
            folderId,
            name: name.trim(),
            ...archiveProfileRequest(profileId, profileSnapshot),
          },
          signal,
          fallback: ARCHIVE_REQUEST_FAILED,
        }
      )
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
    if (!signal.aborted) {
      setBusy(false)
      onBusyChange(false)
    }
  }

  if (result)
    return (
      <ExtractDone
        result={result}
        withProfile={!!profileId}
        onClose={onClose}
      />
    )

  return (
    <>
      <DialogHeader className="shrink-0">
        <DialogTitle>Extract archive</DialogTitle>
        <DialogDescription className="break-words">
          Extract all {manifest.fileCount}{' '}
          {manifest.fileCount === 1 ? 'file' : 'files'} from{' '}
          <span className="font-medium text-foreground">{file.name}</span> into
          a new account folder.
        </DialogDescription>
      </DialogHeader>
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={extract}
        aria-busy={busy}
      >
        <div
          ref={scrollFadeRef}
          className="scroll-fade scroll-fade-tall -ml-1 min-h-0 space-y-5 overflow-y-auto pl-1 pr-1"
        >
          <ArchiveDestination
            value={folderId}
            onChange={setFolderId}
            disabled={busy}
            allowFolders
            onCreating={(state) => {
              setNewFolder(state)
              // The dialog stays until the folder is made.
              onBusyChange(busy || state === 'saving')
            }}
          />
          <div className="space-y-2">
            <Label htmlFor="archive-extract-name">New folder name</Label>
            <Input
              id="archive-extract-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={FOLDER_NAME_MAX_LENGTH}
              disabled={busy}
            />
            <p className="break-words text-xs text-muted-foreground">
              {folderId
                ? `Created inside ${folderPath(folders, folderId) || 'the selected folder'}.`
                : 'A new top-level folder will hold the extracted files.'}{' '}
              Existing folders and files will not be overwritten.
            </p>
          </div>
          <ArchiveProfile
            value={profileId}
            onChange={(value) => {
              setProfileId(value)
              setProfileSnapshot(null)
            }}
            refreshKey={profileRefreshKey}
            onSnapshotChange={setProfileSnapshot}
            disabled={busy}
            onManage={profiles.manage}
          />
          <Alert variant="info" role="status">
            <Lock aria-hidden="true" />
            <AlertDescription>
              Files keep the archive’s folder structure. No file password
              carries over, and the archive stays in place. Uses up to{' '}
              {formatBytes(manifest.totalBytes)} of your storage.
            </AlertDescription>
          </Alert>
        </div>
        {/* Outside the scrolling fields, so they show wherever the fields
            are scrolled to. */}
        <ExtractStatus error={error} busy={busy} />
        {/* A margin, not padding, so the divider ends with the fields above
            it (the body keeps a 4px gutter on the right). */}
        <DialogFooter className="mr-1 mt-4 shrink-0 border-t pt-4">
          <Button
            type="button"
            variant="outline"
            disabled={locked}
            onClick={onBack}
          >
            <ArrowLeft className="mr-2 h-4 w-4" aria-hidden="true" />
            Back to archive
          </Button>
          <Button type="submit" disabled={!canSubmit}>
            {busy && (
              <Loader2
                className="mr-2 h-4 w-4 animate-spin"
                aria-hidden="true"
              />
            )}
            Extract files
          </Button>
        </DialogFooter>
      </form>
      {profiles.dialog}
    </>
  )
}

function ExtractDone({
  result,
  withProfile,
  onClose,
}: {
  result: ExtractResult
  withProfile: boolean
  onClose: () => void
}) {
  return (
    <>
      <DialogHeader>
        <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-primary/10 text-primary sm:mx-0">
          <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
        </span>
        <DialogTitle>Archive extracted</DialogTitle>
        <DialogDescription>
          {result.fileCount} {result.fileCount === 1 ? 'file' : 'files'} (
          {formatBytes(result.totalBytes)}) saved
          {withProfile
            ? ' in the new folder with your upload profile’s settings'
            : result.fileCount === 1
              ? ' as a private file in the new folder'
              : ' as private files in the new folder'}
          .
        </DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Done
        </Button>
        <Button asChild>
          <Link
            href={libraryHref({ folder: result.folderId })}
            onClick={onClose}
          >
            <FolderOpen className="mr-2 h-4 w-4" aria-hidden="true" />
            Open folder
          </Link>
        </Button>
      </DialogFooter>
    </>
  )
}

function ExtractStatus({ error, busy }: { error: string; busy: boolean }) {
  if (!error && !busy) return null
  return (
    <div className="mr-1 mt-4 shrink-0 space-y-3">
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {busy && (
        <p role="status" className="text-sm text-muted-foreground">
          Extracting files… This can take up to two minutes. Keep this dialog
          open.
        </p>
      )}
    </div>
  )
}
