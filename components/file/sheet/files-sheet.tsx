import { useId, useRef, useState } from 'react'

import type { FileType } from '@/types/components/file'
import { useQueryClient } from '@tanstack/react-query'

import { fileActionAllowed } from '@/components/dashboard/file-card/actions'
import { ExpiryRow } from '@/components/file/sheet/expiry-row'
import {
  type ExpiryOutcome,
  expirySummary,
  saveAccess,
  saveExpiry,
} from '@/components/file/sheet/row-helpers'
import { type Access, AccessSegments, Row } from '@/components/file/sheet/rows'
import { SheetFrame } from '@/components/file/sheet/sheet-frame'
import { SheetDescription, SheetTitle } from '@/components/ui/sheet'

import {
  eachFile,
  failureReport,
  sharedAccess,
  sharedExpiry,
} from '@/lib/files/bulk'
import { libraryChanged } from '@/lib/library/changes'
import { countOf } from '@/lib/utils'

import { usePermissions } from '@/hooks/use-permissions'
import { useRequestLifetime } from '@/hooks/use-request-lifetime'
import { useToast } from '@/hooks/use-toast'

/** The first few names, and how many more there are. */
function named(files: readonly FileType[]) {
  const shown = files.slice(0, 3).map((file) => file.name)
  const more = files.length - shown.length
  return more ? `${shown.join(', ')} and ${more} more` : shown.join(', ')
}

/** What the Expires row says for the files together. */
function expiryWords(count: number, expiry: ReturnType<typeof sharedExpiry>) {
  if (!expiry.pending) return 'Never'
  if (expiry.expires) return expirySummary(expiry.expires, expiry.outcome)
  return expiry.pending < count
    ? `${expiry.pending} of ${count} ${expiry.pending === 1 ? 'expires' : 'expire'}`
    : 'At different times'
}

/**
 * The file sheet for the selected files together: its Access and Expires
 * rows, in the same words, with the same controls and the same permissions.
 * A choice changes every file, each through the request that changes one
 * file, so each gets the same checks. Files that couldn't be changed are
 * named with the reason; ones the server no longer has leave the selection.
 */
export function FilesSheet({
  files,
  onClose,
  onChanged,
}: {
  files: FileType[]
  /** The sheet closed. The selection it was opened on stays. */
  onClose: () => void
  /** The files as a change left them, without those that are gone. */
  onChanged: (files: FileType[]) => void
}) {
  const { user } = usePermissions()
  const { toast } = useToast()
  const client = useQueryClient()
  const lifetime = useRequestLifetime()
  const mixId = useId()
  const [busy, setBusy] = useState<'visibility' | 'expiry' | null>(null)
  // How many files the change in progress has answered for, out of how many.
  const [progress, setProgress] = useState({ done: 0, of: 0 })
  const [failure, setFailure] = useState('')
  const running = useRef(false)
  const access = sharedAccess(files)
  const expiry = sharedExpiry(files)
  const saving = `Saving ${Math.min(progress.done + 1, progress.of)} of ${progress.of}…`

  /**
   * Makes one change to each of `targets`; true once every one of them has
   * it. `save` answers with what changed on the file.
   */
  const change = async (
    key: 'visibility' | 'expiry',
    targets: FileType[],
    save: (file: FileType, signal: AbortSignal) => Promise<Partial<FileType>>,
    done: string
  ) => {
    const { signal } = lifetime.current
    // A ref as well as the state: two clicks in one frame both see `busy`
    // unset, but not this.
    if (running.current || signal.aborted) return undefined
    if (!targets.length) return true
    running.current = true
    setBusy(key)
    setProgress({ done: 0, of: targets.length })
    setFailure('')
    const saved = new Map<string, Partial<FileType>>()
    const outcomes = await eachFile(
      targets,
      async (file) => {
        saved.set(file.id, await save(file, signal))
      },
      {
        signal,
        onProgress: (answered) =>
          setProgress({ done: answered, of: targets.length }),
      }
    )
    running.current = false
    if (signal.aborted) return undefined
    setBusy(null)
    const gone = new Set(
      outcomes.flatMap((outcome) => (outcome.gone ? [outcome.file.id] : []))
    )
    // The library shows what was saved, and no longer the files that are gone.
    if (saved.size || gone.size) void libraryChanged(client)
    const report = failureReport(outcomes)
    const left = files
      .filter((file) => !gone.has(file.id))
      .map((file) => ({ ...file, ...saved.get(file.id) }))
    // Files that are gone leave the selection, even when that is all of them.
    onChanged(left)
    if (!left.length) {
      // Nothing is left to change: the sheet closes with the reason.
      toast({
        title: 'Couldn’t save changes',
        description: report ?? 'Try again.',
        variant: 'destructive',
      })
      onClose()
      return false
    }
    if (report) setFailure(report)
    else toast({ title: done })
    return !report
  }

  const setAccess = (visibility: Access) =>
    void change(
      'visibility',
      // A file already there has nothing to change.
      files.filter((file) => file.visibility !== visibility),
      (file, signal) => saveAccess(file.id, { visibility }, signal),
      `${countOf(files.length, 'file')} now ${visibility === 'PUBLIC' ? 'public' : 'private'}`
    )

  const setExpiry = (at: Date | null, outcome: ExpiryOutcome) =>
    change(
      'expiry',
      // Never only has the deadlines that are set to remove.
      at ? files : files.filter((file) => file.expiresAt),
      (file, signal) => saveExpiry(file.id, at, outcome, signal),
      at
        ? `Expiration set for ${countOf(files.length, 'file')}`
        : files.length === 1
          ? 'It no longer expires'
          : `${countOf(files.length, 'file')} no longer expire`
    )

  const mixed = access.value === null && !busy
  return (
    // A change in progress finishes first: its answer belongs here.
    <SheetFrame open onClose={() => !busy && onClose()}>
      <header className="px-5 pb-4 pr-14 pt-5">
        <SheetTitle className="text-base font-semibold leading-snug">
          {countOf(files.length, 'file')}
        </SheetTitle>
        <SheetDescription
          className="mt-1 line-clamp-2 break-words text-sm [overflow-wrap:anywhere]"
          title={files.map((file) => file.name).join('\n')}
        >
          {named(files)}
        </SheetDescription>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <dl className="divide-y divide-border/60 border-y border-border/60">
          <Row label="Access" busy={busy === 'visibility'}>
            <AccessSegments
              value={access.value}
              disabled={!fileActionAllowed(user, 'visibility') || !!busy}
              describedBy={mixed ? mixId : undefined}
              onChange={setAccess}
            />
            {busy === 'visibility' ? (
              <p
                role="status"
                className="mt-1.5 text-xs tabular-nums text-muted-foreground"
              >
                {saving}
              </p>
            ) : (
              mixed && (
                <p
                  id={mixId}
                  className="mt-1.5 text-xs tabular-nums text-muted-foreground"
                >
                  {access.public} public, {access.private} private
                </p>
              )
            )}
          </Row>
          {fileActionAllowed(user, 'expiration') && (
            <ExpiryRow
              expires={expiry.expires}
              outcome={expiry.outcome}
              pending={expiry.pending > 0}
              summary={
                busy === 'expiry' ? saving : expiryWords(files.length, expiry)
              }
              saving={busy === 'expiry'}
              locked={!!busy}
              save={setExpiry}
            />
          )}
        </dl>
        {failure && (
          <p
            role="alert"
            className="break-words px-5 py-3 text-sm text-destructive [overflow-wrap:anywhere]"
          >
            {failure}
          </p>
        )}
      </div>
    </SheetFrame>
  )
}
