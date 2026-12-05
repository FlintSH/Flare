'use client'

import { useState } from 'react'

import type { FileType } from '@/types/components/file'
import { Folder, Inbox, Link2, Loader2, Plus } from 'lucide-react'

import {
  FolderOption,
  folderListClassName,
} from '@/components/folders/folder-option'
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

import { apiRequest } from '@/lib/client/request'
import { folderPath } from '@/lib/folders/navigation'
import { FOLDER_NAME_MAX_LENGTH, type FolderView } from '@/lib/folders/schema'
import { cn } from '@/lib/utils'
import { scrollFadeRef } from '@/lib/utils/scroll-fade'

import { FOLDER_REQUEST_FAILED, useFolders } from '@/hooks/use-folders'
import { useRequestLifetime } from '@/hooks/use-request-lifetime'
import { useToast } from '@/hooks/use-toast'

export function MoveFilesDialog({
  files,
  onClose,
}: {
  files: FileType[]
  onClose: () => void
}) {
  const lifetime = useRequestLifetime()
  const { folders, loading, error: loadError, reload, changed } = useFolders()
  const { toast } = useToast()
  const [destination, setDestination] = useState<string | null | undefined>(
    undefined
  )
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState(false)
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const selectedFolder = folders.find((folder) => folder.id === destination)
  const destinationUnavailable =
    !!destination && !loading && !loadError && !selectedFolder
  const createBlocked = busy || loading || !!loadError || destinationUnavailable
  const selectDestination = (id: string | null) => {
    setDestination(id)
    setError('')
  }
  const matching = folders
    .map((folder) => ({ ...folder, path: folderPath(folders, folder.id) }))
    .filter((folder) =>
      folder.path.toLowerCase().includes(search.toLowerCase())
    )
    .sort((a, b) => a.path.localeCompare(b.path))
  // Busy and error handling shared by moving and creating a folder.
  const run = async (
    fallback: string,
    work: (signal: AbortSignal) => Promise<void>
  ) => {
    const { signal } = lifetime.current
    setBusy(true)
    setError('')
    try {
      await work(signal)
    } catch (error) {
      if (!signal.aborted) {
        setError(error instanceof Error ? error.message : fallback)
      }
    }
    if (!signal.aborted) setBusy(false)
  }
  const move = async () => {
    if (lifetime.current.signal.aborted) return
    if (busy || destination === undefined || destinationUnavailable) return
    await run('Couldn’t move these files.', async (signal) => {
      await apiRequest('/api/files/folders', {
        body: {
          fileIds: files.map((file) => file.id),
          folderId: destination,
        },
        signal,
        fallback: FOLDER_REQUEST_FAILED,
      })
      if (signal.aborted) return
      void changed()
      toast(
        movedToast(
          files.length,
          destination ? folderPath(folders, destination) : null
        )
      )
      onClose()
    })
  }
  const create = async () => {
    if (lifetime.current.signal.aborted) return
    if (busy || !name.trim() || destinationUnavailable) return
    await run('Couldn’t create this folder.', async (signal) => {
      const folder = await apiRequest<FolderView>('/api/folders', {
        body: {
          name: name.trim(),
          parentId: destination ?? null,
        },
        signal,
        fallback: FOLDER_REQUEST_FAILED,
      })
      if (signal.aborted) return
      await changed()
      if (signal.aborted) return
      setDestination(folder.id)
      setCreating(false)
      setName('')
      setSearch('')
    })
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {files.length === 1 ? 'Move file' : `Move ${files.length} files`}
          </DialogTitle>
          <DialogDescription className="break-words">
            <MoveDescription files={files} /> Links, tags, and file privacy stay
            the same.
          </DialogDescription>
        </DialogHeader>
        <Input
          aria-label="Find a folder"
          placeholder="Find a folder…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          disabled={busy}
        />
        {/* The same list as the archive destination picker; its height
            leaves half a row showing when it scrolls. */}
        <div className="rounded-xl border p-1">
          <div
            ref={scrollFadeRef}
            className={cn(folderListClassName, 'max-h-[16.5rem]')}
            role="group"
            aria-label="Destination folder"
            aria-busy={loading || busy}
          >
            <DestinationChoices
              loading={loading}
              loadError={!!loadError}
              onRetry={() => void reload()}
              search={search}
              matching={matching}
              destination={destination}
              busy={busy}
              onSelect={selectDestination}
            />
          </div>
        </div>
        {creating ? (
          <NewFolderForm
            parentPath={destination ? folderPath(folders, destination) : null}
            name={name}
            onNameChange={setName}
            busy={busy}
            blocked={destinationUnavailable}
            onSubmit={() => void create()}
            onCancel={() => setCreating(false)}
          />
        ) : (
          // An action under the list, not one more destination row.
          <Button
            variant="outline"
            size="sm"
            disabled={createBlocked}
            onClick={() => setCreating(true)}
          >
            <Plus aria-hidden="true" />
            New folder
          </Button>
        )}
        {selectedFolder?.shareToken && (
          <Alert variant="info" role="status">
            <Link2 aria-hidden="true" />
            <AlertDescription>
              This folder has a share link. Public files you move here will
              appear on its shared page.
            </AlertDescription>
          </Alert>
        )}
        <MoveNotices unavailable={destinationUnavailable} error={error} />
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={createBlocked || destination === undefined || creating}
            onClick={() => void move()}
          >
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Move here
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function movedToast(count: number, path: string | null) {
  return {
    title: count === 1 ? 'File moved' : `${count} files moved`,
    description: path
      ? `Moved to ${path}.`
      : 'You can find these files in Unfiled.',
  }
}

function MoveDescription({ files }: { files: FileType[] }) {
  if (files.length !== 1) return 'Choose a folder for your selected files.'
  return (
    <>
      Choose a folder for{' '}
      <span className="font-medium text-foreground">{files[0].name}</span>.
    </>
  )
}

function DestinationChoices({
  loading,
  loadError,
  onRetry,
  search,
  matching,
  destination,
  busy,
  onSelect,
}: {
  loading: boolean
  loadError: boolean
  onRetry: () => void
  search: string
  matching: { id: string; path: string }[]
  destination: string | null | undefined
  busy: boolean
  onSelect: (id: string | null) => void
}) {
  if (loading)
    return <p className="p-3 text-sm text-muted-foreground">Loading folders…</p>
  if (loadError)
    return (
      <Button variant="outline" onClick={onRetry}>
        Retry loading folders
      </Button>
    )
  const showUnfiled = 'unfiled'.includes(search.toLowerCase())
  return (
    <>
      {showUnfiled && (
        <FolderOption
          icon={<Inbox aria-hidden="true" />}
          label="Unfiled"
          selected={destination === null}
          disabled={busy}
          onSelect={() => onSelect(null)}
        />
      )}
      {matching.map((folder) => (
        <FolderOption
          key={folder.id}
          icon={<Folder aria-hidden="true" />}
          label={folder.path}
          selected={destination === folder.id}
          disabled={busy}
          onSelect={() => onSelect(folder.id)}
        />
      ))}
      {search && !matching.length && !showUnfiled && (
        <p className="p-3 text-sm text-muted-foreground">
          No matching folders.
        </p>
      )}
    </>
  )
}

function NewFolderForm({
  parentPath,
  name,
  onNameChange,
  busy,
  blocked,
  onSubmit,
  onCancel,
}: {
  parentPath: string | null
  name: string
  onNameChange: (name: string) => void
  busy: boolean
  blocked: boolean
  onSubmit: () => void
  onCancel: () => void
}) {
  return (
    <form
      className="space-y-2 rounded-xl border bg-muted/30 p-3"
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit()
      }}
    >
      <p className="break-words text-xs text-muted-foreground">
        {parentPath
          ? `New folder inside ${parentPath}`
          : 'New top-level folder'}
      </p>
      <Input
        autoFocus
        aria-label="New folder name"
        placeholder="Folder name"
        value={name}
        onChange={(event) => onNameChange(event.target.value)}
        maxLength={FOLDER_NAME_MAX_LENGTH}
        disabled={busy}
      />
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button
          type="submit"
          size="sm"
          disabled={busy || blocked || !name.trim()}
        >
          Create folder
        </Button>
      </div>
    </form>
  )
}

function MoveNotices({
  unavailable,
  error,
}: {
  unavailable: boolean
  error: string
}) {
  return (
    <>
      {unavailable && (
        <p role="alert" className="text-sm text-destructive">
          The selected folder is no longer available. Choose another
          destination.
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </>
  )
}
