import { useState } from 'react'

import type { FileType } from '@/types/components/file'
import { Link2, Loader2 } from 'lucide-react'

import { FolderPicker } from '@/components/folders/folder-picker'
import { FormError } from '@/components/shared/form-error'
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
import { useToast } from '@/hooks/use-toast'

export function MoveFilesDialog({
  files,
  onClose,
}: {
  files: FileType[]
  onClose: () => void
}) {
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
  const move = async () => {
    if (busy || destination === undefined) return
    setMoving(true)
    setError('')
    try {
      await apiRequest('/api/files/folders', {
        body: {
          fileIds: files.map((file) => file.id),
          folderId: destination,
        },
        fallback: FOLDER_REQUEST_FAILED,
      })
      void changed()
      toast(
        movedToast(
          files.length,
          destination ? folderPath(folders, destination) : null
        )
      )
      onClose()
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : 'Couldn’t move these files. Try again.'
      )
    }
    setMoving(false)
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
            Links, tags and access stay the same.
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
            <Link2 />
            <AlertDescription>
              This folder is shared. Its link will show public files you move
              here.
            </AlertDescription>
          </Alert>
        )}
        <FormError error={error} />
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={
              busy ||
              loading ||
              loadError ||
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
