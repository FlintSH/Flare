import { useCallback, useEffect, useRef, useState } from 'react'

import { useVirtualizer } from '@tanstack/react-virtual'
import {
  AlertTriangle,
  ArrowDownToLine,
  ChevronRight,
  File,
  FileArchive,
  FileAudio,
  FileImage,
  FileText,
  FileVideo,
  Folder,
  FolderOpen,
  Link2,
  Loader2,
  Lock,
  type LucideIcon,
  Search,
  X,
} from 'lucide-react'

import { ImageLightbox } from '@/components/file/image-lightbox'
import { PreviewPlaceholder } from '@/components/file/viewer/components/preview-placeholder'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'

import {
  ARCHIVE_BROWSE_LIMITS,
  ARCHIVE_UNLOCK_SECONDS,
  type ArchiveListing,
  type ArchiveListingProgress,
  type ArchiveManifest,
  detectArchiveFormat,
} from '@/lib/archives/shared'
import { retryable, sendRequest } from '@/lib/client/request'
import { fileIdUrls } from '@/lib/files/urls'
import { cn, countOf, formatBytes } from '@/lib/utils'

import { ArchiveEntryPreview } from './archive-entry-preview'
import {
  type ArchiveFileRef,
  type ArchiveLoadUpdate,
  type ArchivePreviewKind,
  type ArchiveRow,
  type ArchiveSource,
  OWNER_ARCHIVE_SOURCE,
  archiveEntryHref,
  archiveEntryName,
  archiveErrorMessage,
  archiveFolderRows,
  archiveListingRequest,
  archiveParent,
  archivePreviewKind,
  buildArchiveTree,
  loadArchiveListing,
  searchArchiveRows,
} from './archive-utils'

const ROW_HEIGHT = 44
const UNLOCK_RENEW_MS = (ARCHIVE_UNLOCK_SECONDS * 1000 * 3) / 4

type LoadState =
  | { status: 'loading' }
  | ArchiveLoadUpdate
  | { status: 'ready'; listing: ArchiveListing }
  | { status: 'error'; message: string; retryable: boolean }

const PREVIEW_ICONS: Record<ArchivePreviewKind, LucideIcon> = {
  image: FileImage,
  video: FileVideo,
  audio: FileAudio,
  text: FileText,
}

function RowIcon({ row }: { row: ArchiveRow }) {
  const className = 'h-4 w-4 shrink-0 text-muted-foreground'
  if (row.type === 'directory')
    return <Folder className="h-4 w-4 shrink-0 text-primary" />
  if (row.issue === 'encrypted') return <Lock className={className} />
  if (row.issue === 'link') return <Link2 className={className} />
  if (row.issue)
    return <AlertTriangle className="h-4 w-4 shrink-0 text-warning" />
  if (detectArchiveFormat(row.path))
    return <FileArchive className={className} />
  const kind = archivePreviewKind(row.path)
  const Icon = kind ? PREVIEW_ICONS[kind] : File
  return <Icon className={className} />
}

function truncationNotice(listing: ArchiveListing) {
  const shown = listing.entries.length.toLocaleString('en-US')
  switch (listing.truncated) {
    case 'entries':
      return `Showing the first ${shown} of ${listing.entryCount.toLocaleString('en-US')} entries. Download the archive to see everything.`
    case 'time':
      return `Flare stopped reading this archive after ${ARCHIVE_BROWSE_LIMITS.scanMs / 60_000} minutes. Showing the ${shown} entries it found.`
    case 'size':
      return `This archive’s file list is too large to read in full. Showing the first ${shown} entries.`
    case 'damaged':
      return `This archive is damaged or incomplete. Showing the ${shown} entries Flare could read.`
    default:
      return null
  }
}

export function ArchiveBrowserContent({
  file,
  source = OWNER_ARCHIVE_SOURCE,
  onExtract,
  active = true,
}: {
  file: ArchiveFileRef
  source?: ArchiveSource
  onExtract?: (manifest: ArchiveManifest) => void
  active?: boolean
}) {
  const [state, setState] = useState<LoadState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [directory, setDirectory] = useState('')
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<ArchiveRow | null>(null)
  // A snapshot, so entries arriving during a read can't shift the viewer.
  const [gallery, setGallery] = useState<Gallery | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const previewRef = useRef<HTMLDivElement>(null)
  const owner = source.kind === 'owner'
  const listing = state.status === 'ready' ? state.listing : null
  const indexing = state.status === 'indexing' ? state : null

  useArchiveLoad(file.id, source, attempt, setState)
  useUnlockRenewal(
    file.id,
    source.kind === 'share' ? source.password : undefined,
    listing?.entries.length ?? null
  )

  const tree = buildArchiveTree(listing?.entries ?? indexing?.entries ?? [])
  const rows = search.trim()
    ? searchArchiveRows(tree, search)
    : archiveFolderRows(tree, directory)
  const images = previewableImages(rows)

  function openDirectory(path: string) {
    setDirectory(path)
    setSearch('')
    setSelected(null)
    scrollRef.current?.scrollTo({ top: 0 })
  }

  function choose(row: ArchiveRow) {
    if (row.type === 'directory') return openDirectory(row.path)
    setSelected(row)
    requestAnimationFrame(() => revealBelowFold(previewRef.current))
  }

  const selectedEntry = active && hasPosition(selected) ? selected : null

  return (
    <div className="min-w-0 space-y-5">
      <ArchiveHeader
        file={file}
        owner={owner}
        state={state}
        folderCount={tree.folderCount}
        onExtract={onExtract}
      />
      {state.status === 'error' ? (
        <ArchiveLoadError
          message={state.message}
          owner={owner}
          retryable={state.retryable}
          onRetry={() => {
            setState({ status: 'loading' })
            setSelected(null)
            setDirectory('')
            setSearch('')
            setAttempt((value) => value + 1)
          }}
        />
      ) : !listing && !indexing ? (
        <ArchiveReading busy={state.status === 'busy'} />
      ) : (
        <>
          {indexing && <IndexingProgress progress={indexing.progress} />}
          <TruncationNotice listing={listing} />
          <ArchiveSearch
            search={search}
            onSearchChange={(value) => {
              setSearch(value)
              scrollRef.current?.scrollTo({ top: 0 })
            }}
            matchCount={rows.length}
            indexing={Boolean(indexing)}
            onOpenMatch={() => {
              choose(rows[0])
              requestAnimationFrame(() =>
                scrollRef.current
                  ?.querySelector<HTMLButtonElement>('[data-row="0"]')
                  ?.focus({ preventScroll: true })
              )
            }}
          />
          <ArchiveBreadcrumbs
            directory={directory}
            search={search}
            resultCount={rows.length}
            onOpen={openDirectory}
          />
          <div className="grid min-w-0 items-start gap-4 md:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
            <ArchiveRowsPane
              scrollRef={scrollRef}
              rows={rows}
              selectedPath={selected?.path}
              search={search}
              onChoose={choose}
              emptyMessage={emptyRowsMessage(search, !!indexing, directory)}
            />
            <EntryPreviewPanel
              panelRef={previewRef}
              file={file}
              source={source}
              entry={selectedEntry}
              onExpandImage={(entry) => setGallery(galleryFor(images, entry))}
            />
          </div>
        </>
      )}
      {gallery && (
        <ImageLightbox
          images={lightboxImages(file.id, source, gallery.images)}
          index={gallery.index}
          onMove={(step) => {
            const index = gallery.index + step
            setGallery({ ...gallery, index })
            setSelected(gallery.images[index])
          }}
          onClose={() => setGallery(null)}
        />
      )}
    </div>
  )
}

type PreviewableEntry = ArchiveRow & { position: number }
type Gallery = { images: PreviewableEntry[]; index: number }

/** On a phone the preview sits below the list; bring it into view. */
function revealBelowFold(preview: HTMLElement | null) {
  if (preview && preview.getBoundingClientRect().top > window.innerHeight)
    preview.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
}

/** A search or folder change can hide the selected image. */
function galleryFor(images: PreviewableEntry[], entry: PreviewableEntry) {
  const index = images.findIndex((image) => image.path === entry.path)
  return index >= 0 ? { images, index } : { images: [entry], index: 0 }
}

function lightboxImages(
  fileId: string,
  source: ArchiveSource,
  images: PreviewableEntry[]
) {
  return images.map(({ path, position }) => ({
    id: String(position),
    name: archiveEntryName(path),
    subtitle: path,
    src: archiveEntryHref(fileId, source, position, { inline: true }),
    downloadUrl: archiveEntryHref(fileId, source, position),
  }))
}

type ArchiveRowsProps = {
  rows: ArchiveRow[]
  selectedPath: string | undefined
  search: string
  onChoose: (row: ArchiveRow) => void
}

function ArchiveRowsPane({
  scrollRef,
  emptyMessage,
  ...list
}: ArchiveRowsProps & {
  scrollRef: React.RefObject<HTMLDivElement | null>
  emptyMessage: string
}) {
  // The list virtualizes against this element. A child's first layout pass
  // runs before React attaches the parent's ref, so it is held in state too:
  // the list renders again once the element exists, instead of showing none.
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(
    null
  )
  const attachScroll = useCallback(
    (element: HTMLDivElement | null) => {
      scrollRef.current = element
      setScrollElement(element)
    },
    [scrollRef]
  )
  return (
    <div
      ref={attachScroll}
      className="max-h-72 min-w-0 overflow-y-auto rounded-xl border md:max-h-[26rem]"
    >
      {list.rows.length ? (
        <ArchiveRowList {...list} scrollElement={scrollElement} />
      ) : (
        <p className="p-6 text-center text-sm text-muted-foreground">
          {emptyMessage}
        </p>
      )}
    </div>
  )
}

/** Reads the listing, streaming progress while the server indexes it. */
function useArchiveLoad(
  fileId: string,
  source: ArchiveSource,
  attempt: number,
  setState: (state: LoadState) => void
) {
  const sourceKind = source.kind
  const password = source.kind === 'share' ? source.password : undefined
  useEffect(() => {
    const controller = new AbortController()
    loadArchiveListing(
      fileId,
      sourceKind === 'share'
        ? { kind: 'share', password }
        : OWNER_ARCHIVE_SOURCE,
      {
        signal: controller.signal,
        onUpdate: setState,
      }
    )
      .then((listing) => {
        if (!controller.signal.aborted) setState({ status: 'ready', listing })
      })
      .catch((cause) => {
        if (controller.signal.aborted) return
        setState({
          status: 'error',
          message: archiveErrorMessage(cause),
          // Damaged or unsupported archives fail the same way every time.
          retryable: retryable(cause),
        })
      })
    return () => controller.abort()
  }, [fileId, sourceKind, password, attempt, setState])
}

function hasPosition(row: ArchiveRow | null): row is PreviewableEntry {
  return row?.position !== undefined
}

function previewableImages(rows: ArchiveRow[]) {
  return rows.filter(
    (row): row is PreviewableEntry =>
      row.type === 'file' &&
      !row.issue &&
      hasPosition(row) &&
      archivePreviewKind(row.path) === 'image'
  )
}

/** Protected previews use a short-lived unlock cookie; renew it while open. */
function useUnlockRenewal(
  fileId: string,
  password: string | undefined,
  listed: number | null
) {
  useEffect(() => {
    if (!password || listed === null) return
    const timer = setInterval(() => {
      const request = archiveListingRequest(
        fileId,
        { kind: 'share', password },
        { after: listed }
      )
      void sendRequest(request.url, { body: request.body }).catch(() => {})
    }, UNLOCK_RENEW_MS)
    return () => clearInterval(timer)
  }, [fileId, password, listed])
}

function ArchiveReading({ busy }: { busy: boolean }) {
  return (
    <div
      role="status"
      className="flex min-h-56 items-center justify-center gap-3 text-sm text-muted-foreground md:min-h-64"
    >
      <Loader2 className="h-5 w-5 animate-spin" />
      {busy ? 'Waiting to read the archive…' : 'Reading archive…'}
    </div>
  )
}

function EntryPreviewPanel({
  panelRef,
  file,
  source,
  entry,
  onExpandImage,
}: {
  panelRef: React.RefObject<HTMLDivElement | null>
  file: ArchiveFileRef
  source: ArchiveSource
  entry: PreviewableEntry | null
  onExpandImage: (entry: PreviewableEntry) => void
}) {
  return (
    <div
      ref={panelRef}
      // On phones an empty preview cell would add a gap before the
      // actions; it appears once a file is chosen.
      className={cn('min-w-0', !entry && 'hidden md:block')}
    >
      {entry ? (
        <ArchiveEntryPreview
          key={entry.path}
          file={file}
          source={source}
          entry={entry}
          onExpandImage={() => onExpandImage(entry)}
        />
      ) : (
        <PreviewPlaceholder
          icon={File}
          title="Choose a file to preview or download"
          description="Images, video, audio and text open without extraction."
          className="hidden min-h-40 md:flex"
        />
      )}
    </div>
  )
}

function emptyRowsMessage(
  search: string,
  indexing: boolean,
  directory: string
) {
  if (search) return 'No matches. Try another name or path.'
  if (indexing) return 'Looking for files…'
  if (directory) return 'This folder is empty.'
  return 'This archive is empty.'
}

function summaryText(state: LoadState, folderCount: number, owner: boolean) {
  if (state.status === 'ready') {
    const { listing } = state
    return `${listing.format.toUpperCase()} · ${countOf(listing.fileCount, 'file')} · ${countOf(folderCount, 'folder')} · ${formatBytes(listing.totalBytes)} unpacked`
  }
  if (state.status === 'indexing') {
    const { progress } = state
    return `Reading ${progress.format.toUpperCase()}… ${countOf(progress.entriesFound, 'entry', 'entries')} found`
  }
  if (state.status === 'busy')
    return 'Other archives are still loading. Retrying shortly…'
  if (!owner) return 'Loading file and folder details…'
  return 'Preview files without adding them to your library.'
}

function ArchiveHeader({
  file,
  owner,
  state,
  folderCount,
  onExtract,
}: {
  file: ArchiveFileRef
  owner: boolean
  state: LoadState
  folderCount: number
  onExtract?: (manifest: ArchiveManifest) => void
}) {
  const listing = state.status === 'ready' ? state.listing : null
  const extract = owner ? onExtract : undefined
  // The alert replaces the progress message on failure. Owners still need
  // the Download archive action. Share pages already have their own.
  if (!owner && state.status === 'error') return null
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {state.status !== 'error' && (
          <div className="min-w-0 space-y-1">
            <p
              className="text-xs leading-relaxed tabular-nums text-muted-foreground"
              aria-live="polite"
            >
              {summaryText(state, folderCount, owner)}
            </p>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          {owner && (
            <Button variant="outline" size="sm" asChild>
              <a href={fileIdUrls(file.id).download} download={file.name}>
                <ArrowDownToLine className="h-4 w-4" />
                Download archive
              </a>
            </Button>
          )}
          {extract && (
            <Button
              size="sm"
              disabled={
                !listing?.entries.length || !listing.extraction.available
              }
              onClick={() => listing && extract(listing)}
            >
              <FolderOpen className="h-4 w-4" />
              Extract all
            </Button>
          )}
        </div>
      </div>
      {extract && listing && !listing.extraction.available && (
        <p className="-mt-3 text-xs leading-relaxed text-muted-foreground">
          {listing.extraction.reason}
        </p>
      )}
    </>
  )
}

function ArchiveLoadError({
  owner,
  message,
  retryable,
  onRetry,
}: {
  owner: boolean
  message: string
  retryable: boolean
  onRetry: () => void
}) {
  return (
    <Alert variant="destructive">
      <AlertTriangle />
      <AlertTitle className="break-words leading-snug">{message}</AlertTitle>
      <AlertDescription>
        <p>
          Try downloading the archive to open it on your device.{' '}
          {owner
            ? 'If the upload was incomplete, upload it again.'
            : 'If the file is incomplete, ask the sender for a new copy.'}
        </p>
        {retryable && (
          <Button
            variant="outline"
            size="sm"
            className="mt-3"
            onClick={onRetry}
          >
            Retry
          </Button>
        )}
      </AlertDescription>
    </Alert>
  )
}

function IndexingProgress({ progress }: { progress: ArchiveListingProgress }) {
  return (
    <div className="space-y-2" role="status">
      <Progress
        value={
          progress.archiveBytes
            ? (progress.bytesRead / progress.archiveBytes) * 100
            : 0
        }
        aria-label="Archive reading progress"
        className="h-1.5"
      />
      <p className="text-xs text-muted-foreground">
        {progress.archiveBytes
          ? `${formatBytes(progress.bytesRead)} of ${formatBytes(progress.archiveBytes)} read. You can preview available entries now.`
          : 'Waiting to start. Preview available files as they appear.'}
      </p>
    </div>
  )
}

function TruncationNotice({ listing }: { listing: ArchiveListing | null }) {
  const notice = listing && truncationNotice(listing)
  if (!notice) return null
  return (
    <Alert variant="warning" role="status">
      <AlertTriangle />
      <AlertDescription>{notice}</AlertDescription>
    </Alert>
  )
}

function ArchiveSearch({
  search,
  onSearchChange,
  matchCount,
  indexing,
  onOpenMatch,
}: {
  matchCount: number
  indexing: boolean
  search: string
  onSearchChange: (search: string) => void
  onOpenMatch: () => void
}) {
  return (
    <div className="relative">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        value={search}
        onChange={(event) => onSearchChange(event.target.value)}
        onKeyDown={(event) => {
          if (
            event.key !== 'Enter' ||
            event.nativeEvent.isComposing ||
            indexing ||
            !search.trim() ||
            matchCount !== 1
          )
            return
          event.preventDefault()
          onOpenMatch()
        }}
        enterKeyHint="search"
        aria-label="Search archive"
        placeholder="Search archive"
        className="pl-9 pr-10"
      />
      {search && (
        <button
          type="button"
          aria-label="Clear archive search"
          onClick={() => onSearchChange('')}
          className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="h-4 w-4" />
        </button>
      )}
    </div>
  )
}

function ArchiveBreadcrumbs({
  directory,
  search,
  resultCount,
  onOpen,
}: {
  directory: string
  search: string
  resultCount: number
  onOpen: (path: string) => void
}) {
  const crumbs = directory
    .split('/')
    .filter(Boolean)
    .map((name, index, parts) => ({
      name,
      path: parts.slice(0, index + 1).join('/'),
    }))
  return (
    // The negative margin lines the first label up with the column.
    <nav
      aria-label="Archive location"
      className="-ml-1 flex min-w-0 flex-wrap items-center gap-1 text-xs text-muted-foreground"
    >
      <button
        type="button"
        className="rounded px-1 py-1 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => onOpen('')}
      >
        Archive root
      </button>
      {crumbs.map((crumb) => (
        <span
          key={crumb.path}
          className="inline-flex min-w-0 items-center gap-1"
        >
          <ChevronRight className="h-3 w-3 shrink-0" />
          <button
            type="button"
            className="min-w-0 break-words rounded px-1 py-1 text-left hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => onOpen(crumb.path)}
          >
            {crumb.name}
          </button>
        </span>
      ))}
      {search && (
        <span className="ml-auto py-1">
          {countOf(resultCount, 'search result')} across archive
        </span>
      )}
    </nav>
  )
}

const ROW_KEYS: Record<string, (current: number, last: number) => number> = {
  ArrowDown: (current, last) => Math.min(last, current + 1),
  ArrowUp: (current) => Math.max(0, current - 1),
  Home: () => 0,
  End: (_, last) => last,
}

function ArchiveRowList({
  rows,
  scrollElement,
  selectedPath,
  search,
  onChoose,
}: ArchiveRowsProps & { scrollElement: HTMLDivElement | null }) {
  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual returns a mutable instance the compiler can't memoize; only this list opts out
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollElement,
    estimateSize: () => ROW_HEIGHT,
    overscan: 8,
  })

  /** Scroll a row into view, then focus it once the list has rendered it. */
  function focusRow(index: number, frames = 3) {
    virtualizer.scrollToIndex(index, { align: 'auto' })
    requestAnimationFrame(() => {
      const row = scrollElement?.querySelector<HTMLButtonElement>(
        `[data-row="${index}"]`
      )
      if (row) row.focus({ preventScroll: true })
      else if (frames > 1) focusRow(index, frames - 1)
    })
  }

  function moveFocus(event: React.KeyboardEvent) {
    const current = Number(
      (event.target as HTMLElement).closest<HTMLElement>('[data-row]')?.dataset
        .row ?? -1
    )
    const last = rows.length - 1
    const step = ROW_KEYS[event.key]
    if (!step || last < 0) return
    event.preventDefault()
    focusRow(step(current, last))
  }

  return (
    <ul
      aria-label="Archive entries"
      className="relative w-full"
      style={{ height: virtualizer.getTotalSize() }}
      onKeyDown={moveFocus}
    >
      {virtualizer.getVirtualItems().map((item) => {
        const row = rows[item.index]
        return (
          <li
            key={`${row.type}:${row.path}`}
            aria-setsize={rows.length}
            aria-posinset={item.index + 1}
            className="absolute left-0 top-0 w-full"
            style={{
              height: ROW_HEIGHT,
              transform: `translateY(${item.start}px)`,
            }}
          >
            <ArchiveRowButton
              row={row}
              index={item.index}
              last={item.index === rows.length - 1}
              selected={row.type === 'file' && selectedPath === row.path}
              search={search}
              onChoose={onChoose}
            />
          </li>
        )
      })}
    </ul>
  )
}

function ArchiveRowButton({
  row,
  index,
  last,
  selected,
  search,
  onChoose,
}: {
  row: ArchiveRow
  index: number
  last: boolean
  selected: boolean
  search: string
  onChoose: (row: ArchiveRow) => void
}) {
  const name = archiveEntryName(row.path)
  const parent = archiveParent(row.path)
  const directory = row.type === 'directory'
  return (
    <button
      type="button"
      data-row={index}
      title={row.path}
      aria-label={`${directory ? 'Open folder' : 'Preview'} ${row.path}${row.issue ? ' (unavailable)' : ''}`}
      aria-pressed={directory ? undefined : selected}
      onClick={() => onChoose(row)}
      className={cn(
        'flex h-full w-full items-center gap-3 px-4 text-left text-sm transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
        !last && 'border-b',
        selected && 'bg-primary/10 font-medium',
        row.issue && 'text-muted-foreground'
      )}
    >
      <RowIcon row={row} />
      <span className="min-w-0 flex-1 truncate">
        {name}
        {search && parent && (
          <span className="ml-2 text-xs text-muted-foreground">{parent}</span>
        )}
      </span>
      {directory ? (
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
      ) : (
        <span className="shrink-0 text-xs font-normal tabular-nums text-muted-foreground">
          {formatBytes(row.size)}
        </span>
      )}
    </button>
  )
}
