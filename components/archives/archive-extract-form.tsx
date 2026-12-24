import { useState } from 'react'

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
import { FOLDER_NAME_MAX_LENGTH } from '@/lib/folders/constants'
import { folderPath } from '@/lib/folders/navigation'
import { libraryHref } from '@/lib/library/contract'
import { allows } from '@/lib/permissions/actions'
import Link from '@/lib/router/link'
import { formatBytes } from '@/lib/utils'
import { scrollFadeRef } from '@/lib/utils/scroll-fade'

import { useFolders } from '@/hooks/use-folders'
import { usePermissions } from '@/hooks/use-permissions'
import { useRequestLifetime } from '@/hooks/use-request-lifetime'

import {
  archiveDestinationView,
  isStaleArchiveProfile,
} from './archive-form-state'
import { ArchiveFormStatus, ArchiveOptionsRow } from './archive-options'
import { useArchiveProfile, useProfileManager } from './archive-profile'
import {
  ARCHIVE_REQUEST_FAILED,
  type ArchiveFileRef,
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
  const [savingFolder, setSavingFolder] = useState(false)
  const [name, setName] = useState(() =>
    archiveBasename(file.name).slice(0, 80)
  )
  const [profileId, setProfileId] = useState<string | null>(null)
  const [profileRefreshKey, setProfileRefreshKey] = useState(0)
  const profile = useArchiveProfile(profileId, profileRefreshKey)
  const profiles = useProfileManager()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<ExtractResult | null>(null)
  const destination = archiveDestinationView(folderId, {
    folders,
    loading,
    error: foldersError,
  })
  const canSubmit =
    !busy &&
    !savingFolder &&
    allows(user, 'extractArchive') &&
    profile.ready &&
    !destination.unavailable &&
    !!name.trim() &&
    !!manifest.entries.length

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
            ...archiveProfileRequest(profile.snapshot),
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
        if (isStaleArchiveProfile(profile.selectedId, cause)) {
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
        withProfile={!!profile.selectedId}
        onClose={onClose}
      />
    )

  return (
    <>
      <DialogHeader className="shrink-0">
        <DialogTitle>Extract archive</DialogTitle>
        <DialogDescription className="break-words">
          <span className="font-medium text-foreground">{file.name}</span>
          {' · '}
          {manifest.fileCount} {manifest.fileCount === 1 ? 'file' : 'files'}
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
                : 'Creates a new top-level folder.'}{' '}
              Existing files and folders stay intact.
            </p>
          </div>
          <ArchiveOptionsRow
            profile={profile}
            destination={destination}
            nest
            disabled={busy}
            publicNote={{
              title: 'The extracted files will be public.',
              text: 'Anyone with a link can open them, even if this archive is private or password-protected.',
            }}
            onProfileChange={setProfileId}
            onFolderChange={setFolderId}
            onFolderSaving={setSavingFolder}
            onManageProfiles={profiles.manage}
          />
          <Alert variant="info" role="status">
            <Lock />
            <AlertDescription>
              Files keep the archive’s folder structure. Passwords don’t carry
              over. The archive stays in place. New files use up to{' '}
              {formatBytes(manifest.totalBytes)}.
            </AlertDescription>
          </Alert>
        </div>
        {/* Outside the scrolling fields, so they show wherever the fields
            are scrolled to. */}
        <div className="mr-1 mt-4 shrink-0 empty:hidden">
          <ArchiveFormStatus
            destination={destination}
            profile={profile}
            problems={[error]}
            busy={busy && 'Extracting files…'}
          />
        </div>
        {/* A margin, not padding, so the divider ends with the fields above
            it (the body keeps a 4px gutter on the right). */}
        <DialogFooter className="mr-1 mt-4 shrink-0 border-t pt-4">
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={onBack}
          >
            <ArrowLeft className="mr-2 h-4 w-4" />
            Back to archive
          </Button>
          <Button type="submit" disabled={!canSubmit}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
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
          <CheckCircle2 className="h-6 w-6" />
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
            <FolderOpen className="mr-2 h-4 w-4" />
            Open folder
          </Link>
        </Button>
      </DialogFooter>
    </>
  )
}
