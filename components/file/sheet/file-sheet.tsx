'use client'

import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import Link from 'next/link'

import { FileType } from '@/types/components/file'
import { useQueryClient } from '@tanstack/react-query'
import { formatDistanceToNowStrict } from 'date-fns'
import {
  ArrowUpRight,
  Check,
  Copy,
  Download,
  Loader2,
  ScanText,
  Trash2,
} from 'lucide-react'

import { isArchiveCandidate } from '@/components/archives/archive-utils'
import { fileActionAllowed } from '@/components/dashboard/file-card/actions'
import { ArchiveBrowserDialog } from '@/components/dashboard/library-dialogs'
import { useFileActions } from '@/components/file/actions/use-file-actions'
import { FileTypeIcon } from '@/components/file/file-type-icon'
import { ExpiryRow } from '@/components/file/sheet/expiry-row'
import {
  expirySummary,
  keepForInlineEditor,
} from '@/components/file/sheet/row-helpers'
import {
  AccessSegments,
  PasswordRow,
  Row,
  rowTextClassName,
  sheetClassName,
  sheetOverlayClassName,
} from '@/components/file/sheet/rows'
import { FileViewer } from '@/components/file/viewer/file-viewer'
import { FolderPicker } from '@/components/folders/folder-picker'
import { TagPicker } from '@/components/tags/tag-picker'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from '@/components/ui/sheet'
import { LinkFormatMenu, useLinkFormat } from '@/components/upload/link-format'

import { copyText } from '@/lib/client/clipboard'
import { sheetNeighbor, sheetSeed, viewImage } from '@/lib/client/file-sheet'
import { isEditable } from '@/lib/client/paste-claim'
import { RefusedRequest, apiRequest } from '@/lib/client/request'
import { fileKind, fileTypeDescription } from '@/lib/files/file-kind'
import { renameExtension } from '@/lib/files/name'
import { fileUrls, thumbnailLoader } from '@/lib/files/urls'
import { folderPath } from '@/lib/folders/navigation'
import { libraryChanged, onLibraryChange } from '@/lib/library/changes'
import { libraryHref } from '@/lib/library/contract'
import { formatLink } from '@/lib/uploads/link-formats'
import { uploadTray } from '@/lib/uploads/tray'
import { cn, formatFileSize } from '@/lib/utils'

import { useFolders } from '@/hooks/use-folders'
import { usePermissions } from '@/hooks/use-permissions'
import { useToast } from '@/hooks/use-toast'

const problem = (failure: unknown) =>
  failure instanceof RefusedRequest || failure instanceof Error
    ? failure.message
    : 'Please try again.'

type SheetStatus = 'loading' | 'ready' | 'missing' | 'failed'

/** Asks Flare for one file: the file and what to show, or only the state. */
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
    // Refused for what was asked (a malformed id): there's no such file.
    const refused =
      failure instanceof RefusedRequest &&
      failure.status >= 400 &&
      failure.status < 500 &&
      failure.status !== 429
    return { state: refused ? 'missing' : 'failed' }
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

/** Opening, missing, or failed: what the sheet shows without a file. */
function SheetPlaceholder({
  status,
  onRetry,
}: {
  status: SheetStatus
  onRetry: () => void
}) {
  return (
    <div
      className={cn(
        'flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center',
        status === 'loading' && 'animate-reveal'
      )}
    >
      <SheetTitle className="text-base">
        {status === 'missing'
          ? 'This file isn’t here'
          : status === 'failed'
            ? 'Couldn’t open it'
            : 'Opening…'}
      </SheetTitle>
      <SheetDescription>
        {status === 'missing'
          ? 'It may have been deleted, or it belongs to another account.'
          : status === 'failed'
            ? 'The server didn’t answer. Check your connection and try again.'
            : ' '}
      </SheetDescription>
      {status === 'failed' && (
        <Button variant="outline" size="sm" onClick={onRetry}>
          Try again
        </Button>
      )}
      {status === 'loading' && (
        <Loader2
          className="h-5 w-5 animate-spin text-muted-foreground"
          aria-hidden="true"
        />
      )}
    </div>
  )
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
  const deleted = useRef(false)
  // Deleting was about the file shown then, not the one after it.
  useEffect(() => {
    deleted.current = false
  }, [id])
  useEffect(
    () =>
      onLibraryChange(() => {
        if (!deleted.current) void load()
      }),
    [load]
  )

  return (
    <Sheet open={open} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        ref={panelRef}
        inert={!open}
        side="right"
        overlayClassName={sheetOverlayClassName}
        // Esc in a field being edited closes that field, not the sheet.
        onEscapeKeyDown={(event) => {
          if (keepForInlineEditor(event)) event.preventDefault()
        }}
        // The sheet itself takes focus, not its close button.
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          ;(event.currentTarget as HTMLElement | null)?.focus()
        }}
        tabIndex={-1}
        // Busy while the next file loads over the one before.
        aria-busy={status === 'loading'}
        // ← and → step through the library's files, outside fields.
        onKeyDown={(event) => stepKey(event, id, onStep)}
        className={sheetClassName}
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
                deleted.current = true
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
            onRetry={() => {
              // The file before isn't shown again while this one retries.
              if (file && file.id !== id) setFile(null)
              setAnswer({ for: id, state: 'loading' })
              void load()
            }}
          />
        )}
      </SheetContent>
    </Sheet>
  )
}

/**
 * Saves one change, `key` busy while it runs; true once it saved. `done` is
 * what the toast says, worked out once it saved when it is a function. With
 * no `done` the caller says how it went itself: nothing is toasted, and a
 * failure is thrown to it.
 */
type Run = (
  key: string,
  work: () => Promise<Partial<FileType> | void>,
  done: string | (() => string) | null
) => Promise<boolean | undefined>

type FileActions = ReturnType<typeof useFileActions>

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
          <SheetDescription className="text-xs">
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
                    fallback: 'Please try again.',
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
              The link stays the same.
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
  // Every open library reloads, this sheet included.
  const changed = () => libraryChanged(client)
  const actions = useFileActions(file, {
    ocr: true,
    onDelete: () => {
      onDeleted()
      // Upload's list no longer offers a link that's gone.
      uploadTray().forgetFile(file.id)
      void libraryChanged(client)
      onClose()
    },
  })

  // A save that went through shows at once, from what was saved, even if
  // the reload after it fails; `work` answers with what changed.
  const running = useRef(false)
  const run: Run = (key, work, done) => {
    // A ref as well as the state: two clicks in one frame both see `busy`
    // unset, but not this.
    if (busy || running.current) return Promise.resolve(undefined)
    running.current = true
    setBusy(key)
    return work()
      .then((saved) => {
        if (saved) onSaved(saved)
        // The lists elsewhere catch up in the background; this sheet already
        // shows what was saved, so it doesn't wait for them.
        void changed()
        if (done) toast({ title: typeof done === 'function' ? done() : done })
        return true
      })
      .catch((failure: unknown) => {
        if (!done) throw failure
        toast({
          title: 'That didn’t save',
          description: problem(failure),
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
    run(
      key,
      async () => {
        const updated = await apiRequest<
          Pick<FileType, 'visibility' | 'hasPassword'>
        >(`/api/files/${file.id}`, {
          method: 'PATCH',
          body,
          fallback: 'Please try again.',
        })
        return {
          visibility: updated.visibility,
          hasPassword: updated.hasPassword,
        }
      },
      done
    )

  const link = fileUrls(file, {
    origin: typeof window === 'undefined' ? '' : window.location.origin,
  }).page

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
              {file.views.toLocaleString()}{' '}
              {file.views === 1 ? 'view' : 'views'} ·{' '}
              {file.downloads.toLocaleString()}{' '}
              {file.downloads === 1 ? 'download' : 'downloads'}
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

/** The file itself, as large as the sheet allows, or its icon. */
function SheetPreview({
  file,
  actions,
  canBrowseArchive,
  onBrowse,
}: {
  file: FileType
  actions: FileActions
  canBrowseArchive: boolean
  onBrowse: () => void
}) {
  // A still picture is shown at the sheet's size, not downloaded whole for
  // each step; an animation or a drawing is shown as it is. The original
  // when the smaller copy can't be made.
  const sized = /^image\/(jpeg|png|webp|avif|heic|heif|tiff|bmp)$/.test(
    file.mimeType
  )
  const [sizedFailed, setSizedFailed] = useState<string | null>(null)
  const kind = fileKind(file)
  const urls = fileUrls(file)
  return (
    <div className="relative shrink-0">
      <div className="max-h-[27dvh] min-h-24 shrink-0 overflow-auto border-y border-border/60 bg-muted/20 sm:max-h-[42dvh]">
        {kind.kind === 'archive' ||
        kind.kind === 'other' ||
        kind.kind === 'unsupported-archive' ? (
          <div className="flex flex-col items-center gap-3 p-8">
            <FileTypeIcon
              file={file}
              className="h-10 w-10 text-muted-foreground"
            />
            {isArchiveCandidate(file.name, file.mimeType) &&
              canBrowseArchive && (
                <Button variant="outline" size="sm" onClick={onBrowse}>
                  Browse archive
                </Button>
              )}
          </div>
        ) : kind.kind === 'image' ? (
          // The whole picture, fitted, rather than the share page's frame.
          // The content route, which counts no view: looking at your own
          // file isn't a visit. Its one action sits on its corner.
          <div className="relative mx-auto w-fit max-w-full">
            <a
              href={urls.content}
              target="_blank"
              rel="noopener noreferrer"
              title="View full size"
              // In the library, its viewer, which steps through the images.
              onClick={(event) => {
                if (
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey
                )
                  return
                if (viewImage(file)) event.preventDefault()
              }}
            >
              <img
                src={
                  sized && sizedFailed !== file.id
                    ? thumbnailLoader({ src: urls.thumbnail, width: 960 })
                    : urls.content
                }
                onError={() => {
                  if (sized) setSizedFailed(file.id)
                }}
                alt={file.name}
                className="mx-auto max-h-[27dvh] w-auto max-w-full object-contain sm:max-h-[42dvh]"
              />
            </a>
            {actions.offered('ocr') && (
              // What you can do with the picture, on it.
              <Button
                variant="secondary"
                size="sm"
                className="absolute bottom-2 right-2 h-8 shadow-sm"
                disabled={actions.ocrBusy}
                onClick={actions.offered('ocr')?.run}
              >
                <ScanText className="h-4 w-4" aria-hidden="true" />
                {actions.ocrBusy ? 'Extracting text…' : 'Extract text'}
              </Button>
            )}
          </div>
        ) : (
          <FileViewer
            ownView
            file={{
              id: file.id,
              name: file.name,
              urlPath: file.urlPath,
              mimeType: file.mimeType,
              visibility: file.visibility,
              size: Math.round(file.size * 1024 * 1024),
              ...kind,
            }}
          />
        )}
      </div>
    </div>
  )
}

/** The file's link, to copy in the format chosen. */
function LinkBar({ file, link }: { file: FileType; link: string }) {
  const { toast } = useToast()
  const [format, setFormat] = useLinkFormat()
  const [copied, setCopied] = useState(false)
  const copiedTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(copiedTimer.current), [])
  const copyLink = async () => {
    const text = formatLink(format, {
      link,
      name: file.name,
      type: file.mimeType,
    })
    if (await copyText(text)) {
      setCopied(true)
      // Each copy shows Copied for its own two seconds.
      clearTimeout(copiedTimer.current)
      copiedTimer.current = setTimeout(() => setCopied(false), 2000)
      toast({ title: 'Link copied' })
    } else
      toast({
        title: 'Couldn’t copy the link',
        description: 'Select it and copy it yourself.',
        variant: 'destructive',
      })
  }
  return (
    <div className="flex items-center gap-2 px-5 py-4">
      <code
        className="min-w-0 flex-1 truncate rounded-lg border border-border/60 bg-background/60 px-3 py-2 font-mono text-xs text-muted-foreground"
        title={link}
      >
        {/* On a phone the path, which tells files apart, gets the room. */}
        <span className="max-sm:hidden">
          {link.replace(/^https?:\/\//, '').split('/')[0]}
        </span>
        {link.replace(/^https?:\/\/[^/]+/, '')}
      </code>
      <Button size="sm" className="h-9" onClick={() => void copyLink()}>
        {copied ? (
          <Check className="h-4 w-4" aria-hidden="true" />
        ) : (
          <Copy className="h-4 w-4" aria-hidden="true" />
        )}
        {copied ? 'Copied' : 'Copy'}
      </Button>
      <LinkFormatMenu
        format={format}
        onChange={(next) => {
          setFormat(next)
          setCopied(false)
        }}
      />
    </div>
  )
}

function FileExpiryRow({
  file,
  busy,
  run,
}: {
  file: FileType
  busy: string | null
  run: Run
}) {
  // One Date per value: the date dialog resets to it whenever it changes.
  const expires = useMemo(
    () => (file.expiresAt ? new Date(file.expiresAt) : null),
    [file.expiresAt]
  )
  const outcome = file.expiryAction ?? 'DELETE'
  return (
    <ExpiryRow
      expires={expires}
      outcome={outcome}
      pending={expires !== null}
      summary={expirySummary(expires, outcome)}
      saving={busy === 'expiry'}
      locked={!!busy}
      save={(at, action) =>
        run(
          'expiry',
          async () => {
            await apiRequest(`/api/files/${file.id}/expiry`, {
              ...(at
                ? { body: { expiresAt: at.toISOString(), action } }
                : { method: 'DELETE' }),
              fallback: 'Please try again.',
            })
            return at
              ? {
                  expiresAt: at.toISOString(),
                  expiryAction: action as FileType['expiryAction'],
                }
              : { expiresAt: null }
          },
          at ? 'Expiration set' : 'It no longer expires'
        )
      }
    />
  )
}

function FolderRow({
  file,
  busy,
  canMove,
  run,
}: {
  file: FileType
  busy: string | null
  canMove: boolean
  run: Run
}) {
  const { folders } = useFolders()
  const [choosing, setChoosing] = useState(false)
  const folder = folders.find(({ id }) => id === file.folderId)
  // A folder made in the list is chosen before this row hears of it, so the
  // toast reads its name from the folders as they are once the move saved.
  const listed = useRef(folders)
  useEffect(() => {
    listed.current = folders
  }, [folders])
  const move = (folderId: string | null) => {
    setChoosing(false)
    if (folderId === (file.folderId ?? null)) return
    void run(
      'move',
      async () => {
        await apiRequest('/api/files/folders', {
          body: { fileIds: [file.id], folderId },
          fallback: 'Please try again.',
        })
        return { folderId }
      },
      () =>
        folderId
          ? `Moved to ${
              listed.current.some(({ id }) => id === folderId)
                ? folderPath(listed.current, folderId)
                : 'the folder'
            }`
          : 'Moved to Unfiled'
    )
  }
  return (
    <Row label="Folder" busy={busy === 'move'}>
      <div className={cn(rowTextClassName, 'gap-1')}>
        <Link
          href={libraryHref({ folder: file.folderId ?? 'unfiled' })}
          className="flex-1 truncate underline-offset-4 hover:underline"
        >
          {folder?.name ?? 'Unfiled'}
        </Link>
        {canMove && (
          <Popover
            open={choosing}
            // Not while its own move saves: the list would offer a second.
            onOpenChange={(open) => setChoosing(open && busy !== 'move')}
          >
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="h-8"
                // Its own move leaves it able to take focus: the list
                // closes onto it, so the keys stay in the sheet.
                disabled={!!busy && busy !== 'move'}
                aria-disabled={busy === 'move' || undefined}
              >
                Move
              </Button>
            </PopoverTrigger>
            {/* Inside the sheet, where the list scrolls and takes the keys. */}
            <PopoverContent
              inDialog
              align="end"
              className="w-72 max-w-[calc(100vw-2rem)] p-2"
            >
              {/* The list the selection's Move has: a folder that isn't
                  there yet is made in it, and the file moves into it. */}
              <FolderPicker value={file.folderId ?? null} onChange={move} />
            </PopoverContent>
          </Popover>
        )}
      </div>
    </Row>
  )
}

function TagsRow({
  file,
  busy,
  canEdit,
  run,
}: {
  file: FileType
  busy: string | null
  canEdit: boolean
  run: Run
}) {
  const fileTags = file.tags ?? []
  const retag = async (
    tag: { id: string; name: string },
    action: 'add' | 'remove'
  ) => {
    // The list says what it added or removed, and shows a failure under its
    // field, as it does for a selection: no toast as well.
    const saved = await run(
      'tags',
      async () => {
        await apiRequest('/api/files/tags', {
          method: 'PATCH',
          body: { fileIds: [file.id], tagId: tag.id, action },
          fallback: 'Please try again.',
        })
        // The file's tags as they now are, shown before the reload.
        return {
          tags:
            action === 'remove'
              ? fileTags.filter(({ id }) => id !== tag.id)
              : fileTags.some(({ id }) => id === tag.id)
                ? fileTags
                : [...fileTags, { id: tag.id, name: tag.name }],
        }
      },
      null
    )
    // Another change to this file was still saving.
    if (saved === undefined) throw new Error('Please try again.')
  }
  return (
    <Row label="Tags" busy={busy === 'tags'}>
      <div className={cn(rowTextClassName, 'flex-wrap gap-1.5')}>
        {fileTags.length ? (
          fileTags.map((tag) => (
            <Link
              key={tag.id}
              href={libraryHref({ tag: tag.id })}
              className="rounded-md border border-border/60 bg-muted/70 px-1.5 py-0.5 text-xs hover:bg-muted"
            >
              {tag.name}
            </Link>
          ))
        ) : (
          <span className="text-muted-foreground">None</span>
        )}
        {canEdit && (
          <Popover>
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="ml-auto h-8"
                // A tag saving from the list leaves its button as it is.
                disabled={!!busy && busy !== 'tags'}
              >
                {fileTags.length ? 'Edit' : 'Add'}
              </Button>
            </PopoverTrigger>
            <PopoverContent
              inDialog
              align="end"
              className="w-72 max-w-[calc(100vw-2rem)] p-2"
            >
              {/* The list the selection's Edit tags has: a name that isn't a
                  tag yet is created and added to the file with Enter. */}
              <TagPicker
                value={fileTags.map(({ id }) => id)}
                onToggle={retag}
              />
            </PopoverContent>
          </Popover>
        )}
      </div>
    </Row>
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
          <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
          Share page
        </a>
      </Button>
      <Button variant="outline" size="sm" asChild>
        <a href={urls.download} download={file.name}>
          <Download className="h-4 w-4" aria-hidden="true" />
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
          <Trash2 className="h-4 w-4" aria-hidden="true" />
          Delete
        </Button>
      )}
    </footer>
  )
}
