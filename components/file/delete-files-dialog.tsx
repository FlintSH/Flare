import { useState } from 'react'

import type { FileType } from '@/types/components/file'
import { useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'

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
import { failureReason } from '@/lib/files/bulk'
import { libraryChanged } from '@/lib/library/changes'
import { scrollFadeRef } from '@/lib/utils/scroll-fade'

import { useRequestLifetime } from '@/hooks/use-request-lifetime'
import { toast } from '@/hooks/use-toast'

const TRY_AGAIN = 'Try again.'

/**
 * Confirms and deletes the selected files. Files that couldn't be deleted
 * stay selected and listed here, with the reason, to try again.
 */
export function DeleteFilesDialog({
  files,
  onRemaining,
  onClose,
}: {
  files: FileType[]
  /** The files still selected after an attempt: those that failed, if any. */
  onRemaining: (files: FileType[]) => void
  onClose: () => void
}) {
  const lifetime = useRequestLifetime()
  const client = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const count = files.length

  const remove = async () => {
    const { signal } = lifetime.current
    if (busy || signal.aborted) return
    setBusy(true)
    setFailure('')
    try {
      await apiRequest('/api/files/delete', {
        body: { fileIds: files.map((file) => file.id) },
        signal,
        fallback: TRY_AGAIN,
      })
    } catch (error) {
      if (signal.aborted) return
      setBusy(false)
      setFailure(
        `${count === 1 ? 'Couldn’t delete this file' : `Couldn’t delete ${count} files`}: ${failureReason(error)}`
      )
      return
    }
    // Deleted all at once. One the server no longer had is gone all the same.
    setBusy(false)
    onRemaining([])
    void libraryChanged(client)
    toast({ title: count === 1 ? 'File deleted' : `${count} files deleted` })
    onClose()
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent className="rounded-2xl sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {count === 1 ? 'Delete this file?' : `Delete ${count} files?`}
          </DialogTitle>
          <DialogDescription>
            {count === 1
              ? 'This permanently deletes the file. Its shared link will stop working.'
              : 'This permanently deletes the selected files. Their shared links will stop working.'}
          </DialogDescription>
        </DialogHeader>
        <ul
          ref={scrollFadeRef}
          aria-label="Files to delete"
          className="max-h-48 space-y-1 overflow-y-auto rounded-xl border p-3 text-sm"
        >
          {files.map((file) => (
            <li
              key={file.id}
              className="break-words [overflow-wrap:anywhere]"
              title={file.name}
            >
              {file.name}
            </li>
          ))}
        </ul>
        {failure && (
          <p role="alert" className="text-sm text-destructive">
            {failure}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            {count === 1 ? 'Keep file' : 'Keep files'}
          </Button>
          <Button
            variant="destructive"
            disabled={busy}
            onClick={() => void remove()}
          >
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {busy
              ? 'Deleting…'
              : failure
                ? 'Try again'
                : count === 1
                  ? 'Delete file'
                  : `Delete ${count} files`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
