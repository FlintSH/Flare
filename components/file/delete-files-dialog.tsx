'use client'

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

import { RefusedRequest, apiRequest } from '@/lib/client/request'
import { libraryChanged } from '@/lib/library/changes'
import { scrollFadeRef } from '@/lib/utils/scroll-fade'

import { useRequestLifetime } from '@/hooks/use-request-lifetime'
import { useToast } from '@/hooks/use-toast'

/** Deletions in flight at once: quick for 100 files, light on the server. */
const AT_ONCE = 4

const TRY_AGAIN = 'Please try again.'

type Outcome = { file: FileType; error?: string }

/** Deletes each file with the single-file endpoint, a few at a time. */
async function deleteEach(
  files: FileType[],
  signal: AbortSignal,
  onProgress: (done: number) => void
) {
  const outcomes: Outcome[] = []
  let next = 0
  const worker = async () => {
    while (next < files.length && !signal.aborted) {
      const file = files[next++]
      try {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- a few workers share the queue so the account's storage total updates in turn
        await apiRequest(`/api/files/${file.id}`, {
          method: 'DELETE',
          signal,
          fallback: TRY_AGAIN,
        })
        outcomes.push({ file })
      } catch (error) {
        outcomes.push({
          file,
          error: error instanceof RefusedRequest ? error.message : TRY_AGAIN,
        })
      }
      onProgress(outcomes.length)
    }
  }
  await Promise.all(Array.from({ length: AT_ONCE }, worker))
  return outcomes
}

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
  /** The files still selected after an attempt: those that failed. */
  onRemaining: (files: FileType[]) => void
  onClose: () => void
}) {
  const lifetime = useRequestLifetime()
  const client = useQueryClient()
  const { toast } = useToast()
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(0)
  const [failure, setFailure] = useState('')
  const count = files.length

  const remove = async () => {
    const { signal } = lifetime.current
    if (busy || signal.aborted) return
    setBusy(true)
    setDone(0)
    setFailure('')
    const outcomes = await deleteEach(files, signal, setDone).finally(() => {
      if (!signal.aborted) setBusy(false)
    })
    if (signal.aborted) return
    const failed = outcomes.filter((outcome) => outcome.error)
    const deleted = outcomes.length - failed.length
    if (deleted) void libraryChanged(client)
    if (!failed.length) {
      toast({ title: count === 1 ? 'File deleted' : `${count} files deleted` })
      onClose()
      return
    }
    // Keep the selection's order for the files left.
    const left = new Set(failed.map((outcome) => outcome.file.id))
    onRemaining(files.filter((file) => left.has(file.id)))
    const reasons = [...new Set(failed.map((outcome) => outcome.error))]
    setFailure(
      `${deleted ? `Deleted ${deleted} of ${outcomes.length}. ` : ''}${
        failed.length === 1
          ? 'This file couldn’t be deleted'
          : `These ${failed.length} files couldn’t be deleted`
      }: ${reasons.join(' ')}`
    )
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
            {count === 1 ? 'It' : 'They'} will be permanently deleted and{' '}
            {count === 1 ? 'its shared link' : 'their shared links'} will stop
            working.
          </DialogDescription>
        </DialogHeader>
        <ul
          ref={scrollFadeRef}
          aria-label="Files to delete"
          className="max-h-48 space-y-1 overflow-y-auto rounded-xl border p-3 text-sm"
        >
          {files.map((file) => (
            <li key={file.id} className="truncate" title={file.name}>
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
              ? `Deleting ${Math.min(done + 1, count)} of ${count}…`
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
