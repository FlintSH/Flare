import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'

import { FileType } from '@/types/components/file'
import { useQueryClient } from '@tanstack/react-query'
import { formatDistanceToNowStrict } from 'date-fns'
import { ArrowUpRight, Download, Trash2 } from 'lucide-react'

import { fileActionAllowed } from '@/components/dashboard/file-card/actions'
import { ArchiveBrowserDialog } from '@/components/dashboard/library-dialogs'
import { useFileActions } from '@/components/file/actions/use-file-actions'
import { saveAccess } from '@/components/file/sheet/row-helpers'
import {
  AccessSegments,
  PasswordRow,
  Row,
  rowTextClassName,
} from '@/components/file/sheet/rows'
import {
  SheetFrame,
  SheetPlaceholder,
  type SheetStatus,
  refusedFor,
} from '@/components/file/sheet/sheet-frame'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SheetDescription, SheetTitle } from '@/components/ui/sheet'

import { sheetNeighbor, sheetSeed } from '@/lib/client/file-sheet'
import { isEditable } from '@/lib/client/paste-claim'
import { apiRequest } from '@/lib/client/request'
import { fileTypeDescription } from '@/lib/files/file-kind'
import { renameExtension } from '@/lib/files/name'
import { fileUrls } from '@/lib/files/urls'
import { libraryChanged, onLibraryChange } from '@/lib/library/changes'
import { uploadTray } from '@/lib/uploads/tray'
import { cn, countOf, formatFileSize } from '@/lib/utils'

import { usePermissions } from '@/hooks/use-permissions'
import { useToast } from '@/hooks/use-toast'

import { FileExpiryRow, FolderRow, TagsRow } from './file-rows'
import { LinkBar, SheetPreview } from './sheet-preview'

async function requestSheetFile(
  id: string,
  signal?: AbortSignal
): Promise<{ file?: FileType | null; state: SheetStatus }> {
  try {
    const list = await apiRequest<FileType[]>(
      `/api/files?${new URLSearchParams({ ids: id, limit: '1' })}`,
      { signal }
    )
    // The file asked for, exactly (the list reads commas as several).
    const found = Array.isArray(list)
      ? list.find((entry) => entry.id === id)
      : undefined
    return { file: found ?? null, state: found ? 'ready' : 'missing' }
  } catch (failure) {
    return { state: refusedFor(failure) ? 'missing' : 'failed' }
  }
}

/** ← and → step through the library's files, outside fields. */
function stepKey(
  event: KeyboardEvent<HTMLElement>,
  id: string,
  onStep: (id: string) => void
) {
  if (
    // Keys from its dialogs (portalled, but bubbling here in React)
    // belong to them.
    !event.currentTarget.contains(event.target as Node) ||
    (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') ||
    // A player that used the key (to seek) keeps it.
    event.defaultPrevented ||
    event.altKey ||
    event.metaKey ||
    event.ctrlKey ||
    // Extending a selection.
    event.shiftKey ||
    isEditable(event.target) ||
    // A player seeks with them, after this runs.
    (event.target as Element).closest?.(
      'video, audio, [role="slider"], [role="radiogroup"], [role="menu"], [data-inline-editor]'
    )
  )
    return
  const next = sheetNeighbor(id, event.key === 'ArrowLeft' ? -1 : 1)
  if (!next) return
  event.preventDefault()
  // The file being left goes inert and its controls away: focus
  // stays on the sheet, so the arrows keep stepping.
  event.currentTarget.focus()
  onStep(next)
}

/**
 * One file's home inside the app: its preview, its link, and every choice
 * about it as a control you can see and change, instead of a menu and a
 * dialog per setting. Opened from a card, Find, or anything just made.
 */
export function FileSheet({
  id,
  open,
  panelRef,
  onClose,
  onStep,
}: {
  id: string
  open: boolean
  panelRef: React.Ref<HTMLDivElement>
  onClose: () => void
  /** Opens another file in this sheet: the one before or after in Files. */
  onStep: (id: string) => void
}) {
  // A file the library shows is drawn at once from its copy, and read again.
  const [file, setFile] = useState<FileType | null>(() =>
    sheetSeed<FileType>(id)
  )
  // `missing` only when Flare answered that there's no such file of yours;
  // a request that failed keeps the file on screen, or offers to try again.
  // The answer belongs to the file it was for: stepping to another file is
  // "loading" from its first render, with the one before still shown,
  // unless the library has the next one too.
  const [answer, setAnswer] = useState<{
    for: string
    state: SheetStatus
  }>(() => ({ for: id, state: file ? 'ready' : 'loading' }))
  const [seededFor, setSeededFor] = useState(id)
  if (seededFor !== id) {
    setSeededFor(id)
    const seed = sheetSeed<FileType>(id)
    if (seed) {
      setFile(seed)
      setAnswer({ for: id, state: 'ready' })
    }
  }
  const status = answer.for === id ? answer.state : 'loading'
  // Only the newest request answers: a slow one for the file before, or a
  // refresh started earlier, never replaces it.
  const latestRequest = useRef(0)

  const load = useCallback(
    (signal?: AbortSignal) => {
      const request = ++latestRequest.current
      return requestSheetFile(id, signal).then((result) => {
        if (signal?.aborted || request !== latestRequest.current) return
        if (result.file !== undefined) setFile(result.file)
        setAnswer({ for: id, state: result.state })
      })
    },
    [id]
  )
  // Stepping to another file keeps this one on screen until it arrives.
  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [load])
  // A change made anywhere (a card, a dialog, another tab's action here)
  // shows here too.
  // Not once it's deleted from here: it's leaving, and there'd be nothing.
  const deleted = useRef<string>(undefined)
  useEffect(
    () =>
      onLibraryChange(() => {
        if (deleted.current !== id) void load()
      }),
    [id, load]
  )

  return (
    <SheetFrame
      ref={panelRef}
      open={open}
      onClose={onClose}
      // Busy while the next file loads over the one before.
      aria-busy={status === 'loading'}
      onKeyDown={(event) => stepKey(event, id, onStep)}
    >
      {file &&
      (file.id === id ? status !== 'missing' : status === 'loading') ? (
        // While the next file loads, the one before stays in view but
        // can't be acted on: its controls would change the wrong file.
        <div className="contents" inert={file.id !== id}>
          <FileSheetBody
            key={file.id}
            file={file}
            onClose={onClose}
            onDeleted={() => {
              deleted.current = file.id
            }}
            onSaved={(saved) =>
              setFile((current) =>
                current?.id === file.id ? { ...current, ...saved } : current
              )
            }
          />
        </div>
      ) : (
        <SheetPlaceholder
          status={status}
          missing={{
            title: 'File unavailable',
            description:
              'This file may have been deleted or belong to another account.',
          }}
          failed="Couldn’t open this file"
          onRetry={() => {
            // The file before isn't shown again while this one retries.
            if (file && file.id !== id) setFile(null)
            setAnswer({ for: id, state: 'loading' })
            void load()
          }}
        />
      )}
    </SheetFrame>
  )
}

/**
 * Saves one change, `key` busy while it runs; true once it saved. `done` is
 * what the toast says. With no `done` the caller says how it went itself:
 * nothing is toasted, and a failure is thrown to it.
 */
export type Run = (
  key: string,
  work: () => Promise<Partial<FileType> | void>,
  done: string | null
) => Promise<boolean | undefined>

export type FileActions = ReturnType<typeof useFileActions>

function FileSheetHeader({
  file,
  busy,
  run,
}: {
  file: FileType
  busy: string | null
  run: Run
}) {
  const { can: permitted } = usePermissions()
  const extension = renameExtension(file.name)
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <>
      <header className="flex items-start gap-3 px-5 pb-4 pt-5 pr-14">
        <div className="min-w-0 flex-1">
          <SheetTitle
            className="line-clamp-2 break-words text-base font-semibold leading-snug [overflow-wrap:anywhere]"
            title={file.name}
          >
            {file.name}
          </SheetTitle>
          <SheetDescription className="mt-1 text-xs tabular-nums">
            {fileTypeDescription(file)} · {formatFileSize(file.size)} ·{' '}
            {formatDistanceToNowStrict(new Date(file.uploadedAt), {
              addSuffix: true,
            })}
          </SheetDescription>
        </div>
        {permitted('files.update') && draft === null && (
          <Button
            size="sm"
            variant="outline"
            disabled={!!busy}
            onClick={() =>
              setDraft(file.name.slice(0, file.name.length - extension.length))
            }
          >
            Rename
          </Button>
        )}
      </header>
      {draft !== null && (
        <form
          data-inline-editor
          className="space-y-2 px-5 pb-4"
          onKeyDown={(event) => {
            if (event.key === 'Escape' && !busy) setDraft(null)
          }}
          action={async () => {
            const saved = await run(
              'rename',
              async () => {
                const updated = await apiRequest<{ name: string }>(
                  `/api/files/${file.id}/name`,
                  {
                    method: 'PATCH',
                    body: { name: draft.trim() + extension },
                    fallback: 'Try again.',
                  }
                )
                return { name: updated.name }
              },
              'File renamed'
            )
            if (saved) setDraft(null)
          }}
        >
          <div className="flex items-center gap-2">
            <Input
              autoFocus
              aria-label="File name"
              required
              maxLength={255 - extension.length}
              className="min-w-0 flex-1"
              value={draft}
              disabled={!!busy}
              onFocus={(event) => event.target.select()}
              onChange={(event) => setDraft(event.target.value)}
            />
            {extension && (
              <span className="text-sm text-muted-foreground">{extension}</span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <p className="mr-auto text-xs text-muted-foreground">
              The link won’t change.
            </p>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={!!busy}
              onClick={() => setDraft(null)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={
                !!busy ||
                !draft.trim() ||
                draft.trim() + extension === file.name
              }
            >
              {busy === 'rename' ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </form>
      )}
    </>
  )
}

function FileSheetBody({
  file,
  onClose,
  onDeleted,
  onSaved,
}: {
  file: FileType
  onClose: () => void
  onDeleted: () => void
  /** What a save changed, shown before the reload confirms it. */
  onSaved: (saved: Partial<FileType>) => void
}) {
  const { user } = usePermissions()
  const { toast } = useToast()
  const client = useQueryClient()
  const [busy, setBusy] = useState<string | null>(null)
  const [browsing, setBrowsing] = useState(false)
  const can = (id: Parameters<typeof fileActionAllowed>[1]) =>
    fileActionAllowed(user, id)
  const actions = useFileActions(file, {
    ocr: true,
    onDelete: () => {
      onDeleted()
      // Upload's list no longer offers a link that's gone.
      uploadTray().forgetFile(file.id)
      onClose()
    },
  })

  // A save that went through shows at once, from what was saved, even if
  // the reload after it fails; `work` answers with what changed.
  const running = useRef(false)
  const run: Run = (key, work, done) => {
    // Not `busy`: two clicks in one frame both see it unset.
    if (running.current) return Promise.resolve(undefined)
    running.current = true
    setBusy(key)
    return work()
      .then((saved) => {
        if (saved) onSaved(saved)
        // The lists elsewhere catch up in the background; this sheet already
        // shows what was saved, so it doesn't wait for them.
        void libraryChanged(client)
        if (done) toast({ title: done })
        return true
      })
      .catch((failure: unknown) => {
        if (!done) throw failure
        toast({
          title: 'Couldn’t save changes',
          description:
            failure instanceof Error ? failure.message : 'Try again.',
          variant: 'destructive',
        })
        return false
      })
      .finally(() => {
        running.current = false
        setBusy(null)
      })
  }
  const patch = (key: string, body: object, done: string) =>
    run(key, () => saveAccess(file.id, body), done)

  const link = fileUrls(file, { origin: window.location.origin }).page

  return (
    <>
      <FileSheetHeader file={file} busy={busy} run={run} />

      {/* The header and footer stay; what is between them scrolls. */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <SheetPreview
          file={file}
          actions={actions}
          canBrowseArchive={can('browseArchive')}
          onBrowse={() => ArchiveBrowserDialog.show(() => setBrowsing(true))}
        />

        {can('copyLink') && <LinkBar file={file} link={link} />}

        <dl className="divide-y divide-border/60 border-t border-border/60">
          <Row label="Access" busy={busy === 'visibility'}>
            <AccessSegments
              value={file.visibility}
              disabled={!can('visibility') || !!busy}
              onChange={(visibility) =>
                void patch(
                  'visibility',
                  { visibility },
                  visibility === 'PUBLIC' ? 'Now public' : 'Now private'
                )
              }
            />
          </Row>

          {/* A private file keeps the row, which says why it has no password. */}
          {can('password') && (
            <PasswordRow
              visibility={file.visibility}
              hasPassword={file.hasPassword}
              saving={busy === 'password'}
              locked={!!busy}
              onSet={async (password) =>
                Boolean(await patch('password', { password }, 'Password set'))
              }
              onRemove={() =>
                void patch('password', { password: null }, 'Password removed')
              }
            />
          )}

          {can('expiration') && (
            <FileExpiryRow file={file} busy={busy} run={run} />
          )}

          <FolderRow file={file} busy={busy} canMove={can('move')} run={run} />

          <TagsRow
            file={file}
            busy={busy}
            canEdit={can('editTags')}
            run={run}
          />

          <Row label="Activity">
            <p
              className={cn(
                rowTextClassName,
                'tabular-nums text-muted-foreground'
              )}
            >
              {countOf(file.views, 'view')} ·{' '}
              {countOf(file.downloads, 'download')}
            </p>
          </Row>
        </dl>
      </div>

      <SheetFooter file={file} actions={actions} />

      {actions.dialogs}
      {browsing && (
        <ArchiveBrowserDialog file={file} onClose={() => setBrowsing(false)} />
      )}
    </>
  )
}

function SheetFooter({
  file,
  actions,
}: {
  file: FileType
  actions: FileActions
}) {
  const urls = fileUrls(file)
  return (
    <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border/60 bg-overlay px-5 py-4">
      <Button variant="outline" size="sm" asChild>
        <a href={urls.page} target="_blank" rel="noopener noreferrer">
          <ArrowUpRight className="h-4 w-4" />
          Share page
        </a>
      </Button>
      <Button variant="outline" size="sm" asChild>
        <a href={urls.download} download={file.name}>
          <Download className="h-4 w-4" />
          Download
        </a>
      </Button>
      {actions.offered('delete') && (
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto text-destructive hover:bg-danger/10 hover:text-destructive"
          onClick={actions.offered('delete')?.run}
        >
          <Trash2 className="h-4 w-4" />
          Delete
        </Button>
      )}
    </footer>
  )
}
