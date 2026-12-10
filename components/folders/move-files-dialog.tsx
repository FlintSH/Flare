'use client'

import { useState } from 'react'

import type { FileType } from '@/types/components/file'
import { Link2, Loader2 } from 'lucide-react'

import { FolderPicker } from '@/components/folders/folder-picker'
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

import { apiRequest } from '@/lib/client/request'
import { folderPath } from '@/lib/folders/navigation'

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
  const { folders, loading, error: loadError, changed } = useFolders()
  const { toast } = useToast()
  const [destination, setDestination] = useState<string | null | undefined>(
    undefined
  )
  const [moving, setMoving] = useState(false)
  // What the picker is doing with a new folder, which Move waits for.
  const [creating, setCreating] = useState<'idle' | 'naming' | 'saving'>('idle')
  const [error, setError] = useState('')
  const busy = moving || creating === 'saving'
  const selectedFolder = folders.find((folder) => folder.id === destination)
  const destinationUnavailable =
    !!destination && !loading && !loadError && !selectedFolder
  const move = async () => {
    const { signal } = lifetime.current
    if (signal.aborted) return
    if (busy || destination === undefined || destinationUnavailable) return
    setMoving(true)
    setError('')
    try {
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
    } catch (failure) {
      if (!signal.aborted)
        setError(
          failure instanceof Error
            ? failure.message
            : 'Couldn’t move these files.'
        )
    }
    if (!signal.aborted) setMoving(false)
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
            <MoveDescription files={files} />
            Links, tags, and file privacy stay the same.
          </DialogDescription>
        </DialogHeader>
        {/* The same list as the archive destination picker. New folders go
            inside the destination chosen, so a path can be built here. */}
        <FolderPicker
          className="space-y-5"
          label="Destination folder"
          framed
          nest
          value={destination}
          onChange={(id) => {
            setDestination(id)
            setError('')
          }}
          disabled={moving}
          onCreating={setCreating}
        />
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
            disabled={
              busy ||
              loading ||
              !!loadError ||
              destinationUnavailable ||
              destination === undefined ||
              creating !== 'idle'
            }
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
    description: path ? `Moved to ${path}.` : 'Moved to Unfiled.',
  }
}

function MoveDescription({ files }: { files: FileType[] }) {
  if (files.length !== 1) return null
  return (
    <span className="block font-medium text-foreground">{files[0].name}</span>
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
