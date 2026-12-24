import {
  type ComponentProps,
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'

import type { FileType } from '@/types/components/file'
import { format } from 'date-fns'
import {
  AlertCircle,
  CheckSquare,
  ChevronDown,
  FolderOpen,
  RefreshCw,
  SearchX,
  Upload,
} from 'lucide-react'

import { type ArchiveFileRef } from '@/components/archives/archive-utils'
import {
  BATCH_ACTIONS,
  type BatchAction,
  COPY_ITEMS,
  FILE_ACTIONS,
  type FileActionDescriptor,
  fileActionAllowed,
} from '@/components/dashboard/file-card/actions'
import { FileCardSkeleton } from '@/components/dashboard/file-grid/file-card-skeleton'
import { FilterPanel } from '@/components/dashboard/file-grid/filter-panel'
import { SearchField } from '@/components/dashboard/file-grid/search-field'
import { SortMenu } from '@/components/dashboard/file-grid/sort-menu'
import {
  ArchiveBrowserDialog,
  CreateArchiveDialog,
  DeleteFilesDialog,
  FileTagsDialog,
  FilesSheet,
  ImageLightbox,
  MoveFilesDialog,
  TagManager,
} from '@/components/dashboard/library-dialogs'
import { Button } from '@/components/ui/button'
import { useLinkFormat } from '@/components/upload/link-format'

import { fileUrls } from '@/lib/files/urls'
import {
  BATCH_LIMIT,
  type LibraryFilters,
  UNFILED,
  UNTAGGED,
  folderDestination,
  uploadHref,
} from '@/lib/library/contract'
import type { FilterToken, Narrowing } from '@/lib/library/narrowing'
import { allows } from '@/lib/permissions/actions'
import type { PermissionSubject } from '@/lib/permissions/catalog'
import Link from '@/lib/router/link'
import { formatLink } from '@/lib/uploads/link-formats'
import { cn } from '@/lib/utils'

import type { useImageGallery } from '@/hooks/use-image-gallery'

type User = PermissionSubject | null | undefined

/** What each selection action opens. */
const BATCH_DIALOGS: Record<BatchAction, { preload: () => void }> = {
  editTags: FileTagsDialog,
  move: MoveFilesDialog,
  createArchive: CreateArchiveDialog,
  access: FilesSheet,
  delete: DeleteFilesDialog,
}

// A file's folder is changed in its sheet (Folder, Move), not from a menu.
function emptyFolderHint(user: User) {
  const upload = allows(user, ['uploadFiles', 'fileIntoFolder'])
  const move = allows(user, 'moveFiles')
  if (upload && move)
    return 'Upload here or select files in All files and choose Move.'
  if (upload) return 'Upload files to this folder.'
  if (move) return 'In All files, select files and choose Move.'
  return 'Your role can’t add files to folders.'
}

/** Select, the file count and Refresh, beside the library's title. */
export function LibraryActions({
  user,
  selecting,
  hasFiles,
  loading,
  failed,
  total,
  onToggleSelecting,
  onRefresh,
}: {
  user: User
  selecting: boolean
  hasFiles: boolean
  loading: boolean
  failed: boolean
  total: number | undefined
  onToggleSelecting: () => void
  onRefresh: () => void
}) {
  const count = total ?? 0
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="h-8 gap-1.5 px-2"
        disabled={
          (!selecting && !hasFiles) ||
          !BATCH_ACTIONS.some((action) => fileActionAllowed(user, action))
        }
        onClick={onToggleSelecting}
        aria-pressed={selecting}
        aria-label={selecting ? 'Finish selecting files' : 'Select files'}
      >
        <CheckSquare className="h-4 w-4" />
        <span className="hidden sm:inline">
          {selecting ? 'Done' : 'Select'}
        </span>
      </Button>
      <span
        role="status"
        aria-live="polite"
        className="text-xs tabular-nums text-muted-foreground"
      >
        {loading
          ? 'Loading…'
          : failed
            ? 'Unavailable'
            : `${count.toLocaleString('en-US')} ${count === 1 ? 'file' : 'files'}`}
      </span>
      <Button
        variant="ghost"
        size="icon"
        className="h-8 w-8"
        aria-label="Refresh files"
        disabled={loading}
        onClick={onRefresh}
      >
        <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
      </Button>
    </>
  )
}

/** The bar of actions for the selected files, which stays in view. */
export function SelectionBar({
  barRef,
  user,
  files,
  selectedFiles,
  onSelectedFilesChange,
  libraryLoading,
  refreshing,
  onAction,
  onDone,
}: {
  barRef: RefObject<HTMLDivElement | null>
  user: User
  /** The files on screen. */
  files: FileType[]
  selectedFiles: FileType[]
  onSelectedFilesChange: Dispatch<SetStateAction<FileType[]>>
  libraryLoading: boolean
  /** The selection is being checked against the server. */
  refreshing: boolean
  onAction: (action: BatchAction) => void
  onDone: () => void
}) {
  const [expanded, setExpanded] = useState(false)
  const actionsId = useId()
  const selectedIds = new Set(selectedFiles.map((file) => file.id))
  const allVisibleSelected =
    files.length > 0 && files.every((file) => selectedIds.has(file.id))
  const unavailable = !selectedFiles.length || libraryLoading || refreshing
  const someVisibleSelected = files.some((file) => selectedIds.has(file.id))
  // "Select visible files" shows a dash when only some are selected. Set
  // after every render: a click clears the browser's flag even when the
  // selection, and so the values here, stay the same (at the batch limit).
  const selectVisibleRef = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    if (selectVisibleRef.current)
      selectVisibleRef.current.indeterminate =
        !allVisibleSelected && someVisibleSelected
  })
  return (
    <div
      ref={barRef}
      aria-busy={refreshing}
      className="sticky top-24 z-30 grid grid-cols-[1fr_auto] items-center gap-x-2 rounded-xl border border-border bg-overlay px-3 py-1 sm:flex sm:flex-wrap sm:gap-x-3 sm:gap-y-2 sm:px-4 sm:py-3 shadow-lg shadow-black/20 dark:shadow-black/60"
    >
      <label className="flex cursor-pointer items-center gap-2 text-sm max-sm:min-h-10">
        <input
          type="checkbox"
          aria-label="Select visible files"
          className="h-4 w-4 accent-primary"
          checked={allVisibleSelected}
          ref={selectVisibleRef}
          disabled={libraryLoading || !files.length}
          onChange={(event) =>
            onSelectedFilesChange((current) => {
              if (!event.target.checked) {
                const visible = new Set(files.map((file) => file.id))
                return current.filter((file) => !visible.has(file.id))
              }
              const chosen = new Set(current.map((entry) => entry.id))
              return [
                ...current,
                ...files.filter((file) => !chosen.has(file.id)),
              ].slice(0, BATCH_LIMIT)
            })
          }
        />
        <span>
          Select visible<span className="hidden sm:inline"> files</span>
        </span>
      </label>
      <span
        className="row-start-2 text-xs tabular-nums text-muted-foreground"
        role="status"
      >
        <span className="font-medium text-foreground">
          {selectedFiles.length} selected
        </span>{' '}
        · up to {BATCH_LIMIT}
        {refreshing && ' · Refreshing selection…'}
      </span>
      <Button
        size="sm"
        className="col-start-2 row-start-2 mb-1 sm:hidden"
        aria-expanded={expanded}
        aria-controls={actionsId}
        onClick={() => setExpanded(!expanded)}
      >
        Actions
        <ChevronDown
          className={expanded ? 'ml-1 size-4 rotate-180' : 'ml-1 size-4'}
        />
      </Button>
      <div
        id={actionsId}
        className={`${expanded ? 'grid' : 'hidden'} col-span-2 w-full grid-cols-2 gap-2 max-sm:py-2 sm:ml-auto sm:flex sm:w-auto sm:flex-wrap sm:items-center`}
      >
        {BATCH_ACTIONS.map((action) => {
          if (!fileActionAllowed(user, action)) return null
          const {
            icon: Icon,
            batch,
            batchShort,
          }: FileActionDescriptor = FILE_ACTIONS[action]
          return (
            <Button
              key={action}
              size="sm"
              variant="outline"
              className={cn(
                'aria-disabled:pointer-events-none aria-disabled:text-muted-foreground aria-disabled:opacity-50 aria-disabled:grayscale',
                action === 'delete' && 'text-destructive hover:text-destructive'
              )}
              // Not `disabled`, which would take the focus from the button
              // that has it, or gets it back when its dialog closes.
              aria-disabled={unavailable}
              data-action={action}
              onClick={() => !unavailable && onAction(action)}
              // Fetched while the pointer travels to the button.
              onPointerEnter={BATCH_DIALOGS[action].preload}
              onFocus={BATCH_DIALOGS[action].preload}
              // Its whole name, where a phone shows the short one.
              aria-label={batchShort ? batch : undefined}
            >
              <Icon className="mr-2 h-4 w-4" />
              {batchShort ? (
                <>
                  <span className="sm:hidden">{batchShort}</span>
                  <span className="hidden sm:inline">{batch}</span>
                </>
              ) : (
                batch
              )}
            </Button>
          )
        })}
      </div>
      <Button
        variant="ghost"
        size="sm"
        className="col-start-2 row-start-1"
        onClick={onDone}
      >
        Done
      </Button>
    </div>
  )
}

export function LibraryLoading() {
  return (
    <div
      aria-busy="true"
      aria-label="Loading files"
      className="grid animate-reveal gap-4"
      style={{
        gridTemplateColumns:
          'repeat(auto-fit, minmax(min(240px, calc((100% - 16px) / 2)), 1fr))',
      }}
    >
      {Array.from({ length: 8 }, (_, index) => (
        <FileCardSkeleton key={index} />
      ))}
    </div>
  )
}

export function LibraryError({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex min-h-64 flex-col items-center justify-center rounded-xl border border-border/60 bg-panel p-6 text-center">
      <div className="mb-4 rounded-xl bg-destructive/10 p-3 text-destructive">
        <AlertCircle className="h-7 w-7" />
      </div>
      <h2 className="text-balance text-xl font-semibold tracking-tight">
        Couldn’t load your files
      </h2>
      <p className="mb-6 mt-2 max-w-sm text-sm leading-6 text-muted-foreground">
        Check your connection. Your search and filters are saved.
      </p>
      <Button onClick={onRetry}>
        <RefreshCw className="mr-2 h-4 w-4" />
        Try again
      </Button>
    </div>
  )
}

/** Only a tag filter is on: a tag with no files anywhere. */
function onlyTag(filters: LibraryFilters) {
  // In a folder, the tag may have files elsewhere, and that is a filter that
  // found nothing here.
  return (
    !!filters.tag &&
    !filters.folder &&
    !filters.search &&
    !filters.types.length &&
    !filters.visibility.length &&
    !filters.dateFrom &&
    !filters.dateTo
  )
}

function emptyTitle(
  filters: LibraryFilters,
  narrowed: boolean,
  tagName: string,
  emptyFilterTitle: string
) {
  if (onlyTag(filters))
    return filters.tag === UNTAGGED
      ? 'Every file has a tag'
      : `No files tagged “${tagName}” yet`
  if (narrowed) return emptyFilterTitle
  if (filters.folder === UNFILED) return 'Every file is in a folder'
  return filters.folder ? 'No files in this folder yet' : 'No files yet'
}

/**
 * A search or filter that found nothing says so, and offers the one way out:
 * no sentence between the two. A tag with no files yet says how it gets
 * some, to someone who can tag.
 */
function emptyHint(filters: LibraryFilters, narrowed: boolean, user: User) {
  if (onlyTag(filters)) {
    // A file's tags are edited in its sheet (Tags), not from a menu. Tagging
    // needs `tags.manage`, so whoever reads this has Manage tags.
    return filters.tag !== UNTAGGED && allows(user, 'tagFiles')
      ? 'Open a file and add this tag under Tags, select several files, or give it an automatic rule in Manage tags.'
      : null
  }
  if (narrowed || filters.folder === UNFILED) return null
  if (filters.folder) return emptyFolderHint(user)
  return allows(user, 'uploadFiles')
    ? 'Drop files anywhere on this page.'
    : null
}

/** A library, folder or filter with no files, and the way out of it. */
export function EmptyLibrary({
  filters,
  narrowed,
  tags,
  user,
  empty,
  listOpen,
  onWayOut,
  onAllFiles,
}: {
  filters: LibraryFilters
  /** A search or filter is on. */
  narrowed: boolean
  tags: readonly { id: string; name: string }[]
  user: User
  empty: { title: string; action: string; changes: Narrowing }
  /** The search field's list is open. */
  listOpen: boolean
  onWayOut: (changes: Narrowing) => void
  onAllFiles: () => void
}) {
  const activeTagName =
    filters.tag === UNTAGGED
      ? 'Untagged'
      : tags.find((tag) => tag.id === filters.tag)?.name || 'Selected tag'
  const hint = emptyHint(filters, narrowed, user)
  return (
    <div className="flex min-h-64 flex-col items-center justify-center rounded-xl border border-dashed border-border/60 bg-panel p-6 text-center">
      <div className="mb-4 rounded-xl bg-primary/10 p-3 text-primary">
        {narrowed ? (
          <SearchX className="h-7 w-7" />
        ) : (
          <FolderOpen className="h-7 w-7" />
        )}
      </div>
      <h2 className="max-w-full break-words text-balance text-xl font-semibold tracking-tight">
        {emptyTitle(filters, narrowed, activeTagName, empty.title)}
      </h2>
      {hint && (
        <p className="mt-2 max-w-sm text-sm leading-6 text-muted-foreground">
          {hint}
        </p>
      )}
      <div aria-hidden="true" className="h-6" />
      <EmptyLibraryAction
        filters={filters}
        narrowed={narrowed}
        user={user}
        empty={empty}
        listOpen={listOpen}
        onWayOut={onWayOut}
        onAllFiles={onAllFiles}
      />
    </div>
  )
}

function EmptyLibraryAction({
  filters,
  narrowed,
  user,
  empty,
  listOpen,
  onWayOut,
  onAllFiles,
}: {
  filters: LibraryFilters
  narrowed: boolean
  user: User
  empty: { action: string; changes: Narrowing }
  listOpen: boolean
  onWayOut: (changes: Narrowing) => void
  onAllFiles: () => void
}) {
  if (narrowed)
    return (
      <Button
        variant="outline"
        className={listOpen ? 'invisible' : undefined}
        onClick={() => onWayOut(empty.changes)}
      >
        {empty.action}
      </Button>
    )
  if (filters.folder === UNFILED)
    return (
      <Button variant="outline" onClick={onAllFiles}>
        All files
      </Button>
    )
  if (
    !allows(
      user,
      filters.folder ? ['uploadFiles', 'fileIntoFolder'] : 'uploadFiles'
    )
  )
    return null
  return (
    <Button asChild>
      <Link href={uploadHref(filters.folder)}>
        <Upload className="mr-2 h-4 w-4" />
        {filters.folder ? 'Upload here' : 'Upload files'}
      </Link>
    </Button>
  )
}

type Gallery = NonNullable<ReturnType<typeof useImageGallery>['gallery']>

/** The full-screen viewer over the library's images. */
export function LibraryLightbox({
  gallery,
  onIndexChange,
  onClose,
  onMove,
  navigationPending,
  navigationStale,
  fallbackFocusRef,
  canCopyLink,
}: {
  gallery: Gallery
  onIndexChange: (index: number) => void
  onClose: () => void
  onMove: (step: -1 | 1) => void
  navigationPending: boolean
  navigationStale: boolean
  fallbackFocusRef: RefObject<HTMLHeadingElement | null>
  canCopyLink: boolean
}) {
  // Copy gives the format chosen under “Copy as”, as a card's menu does.
  const [linkFormat] = useLinkFormat()
  return (
    <ImageLightbox
      images={gallery.files.map((file) => {
        const urls = fileUrls(file)
        return {
          id: file.id,
          name: file.name,
          src: urls.thumbnail,
          downloadUrl: urls.download,
          shareUrl: urls.page,
          subtitle: format(new Date(file.uploadedAt), 'MMMM d, yyyy'),
        }
      })}
      index={gallery.index}
      onIndexChange={onIndexChange}
      onClose={onClose}
      fallbackFocusRef={fallbackFocusRef}
      onPrevious={() => onMove(-1)}
      onNext={() => onMove(1)}
      hasPrevious={navigationStale || gallery.index > 0 || !gallery.atStart}
      hasNext={
        navigationStale ||
        gallery.index < gallery.files.length - 1 ||
        !gallery.atEnd
      }
      navigationPending={navigationPending}
      positionLabel={
        gallery.pagination
          ? `${gallery.pagination.offset + gallery.index + 1} of ${gallery.pagination.total}`
          : gallery.files[gallery.index].name
      }
      canCopyLink={canCopyLink}
      copyAs={{
        label: COPY_ITEMS[linkFormat],
        text: (link, image) =>
          // The viewer holds pictures only.
          formatLink(linkFormat, { link, name: image.name, type: 'image/*' }),
      }}
    />
  )
}

interface LibraryDialogState {
  managingTags: boolean
  setManagingTags: (open: boolean) => void
  taggingFiles: FileType[] | null
  setTaggingFiles: (files: FileType[] | null) => void
  movingFiles: FileType[] | null
  setMovingFiles: (files: FileType[] | null) => void
  browsingArchive: ArchiveFileRef | null
  setBrowsingArchive: (file: ArchiveFileRef | null) => void
  creatingArchive: FileType[] | null
  setCreatingArchive: (files: FileType[] | null) => void
  deletingFiles: FileType[] | null
  setDeletingFiles: (files: FileType[] | null) => void
  /** The files whose sheet is open: the selection, changed together. */
  editingFiles: FileType[] | null
  setEditingFiles: (files: FileType[] | null) => void
}

/**
 * The library's dialogs: tags, moving, archives, deleting, the files' sheet.
 * Closing one keeps the selection for the next action: only Done in the bar
 * clears it, and files that are deleted or gone leave it.
 */
export function LibraryDialogs({
  dialogs,
  filters,
  onTagDeleted,
  onClosed,
  onSelectedFilesChange,
  sameLibrary,
}: {
  dialogs: LibraryDialogState
  filters: LibraryFilters
  onTagDeleted: (id: string) => void
  /** A selection action's dialog closed, finished or not. */
  onClosed: (action: BatchAction) => void
  onSelectedFilesChange: Dispatch<SetStateAction<FileType[]>>
  /** Whether the library a click was made in is still on the page. */
  sameLibrary: () => () => boolean
}) {
  return (
    <>
      <TagManager
        open={dialogs.managingTags}
        onOpenChange={dialogs.setManagingTags}
        onDeleted={onTagDeleted}
      />
      {dialogs.movingFiles && (
        <MoveFilesDialog
          files={dialogs.movingFiles}
          onClose={() => {
            dialogs.setMovingFiles(null)
            onClosed('move')
          }}
        />
      )}
      {dialogs.browsingArchive && (
        <ArchiveBrowserDialog
          key={dialogs.browsingArchive.id}
          file={dialogs.browsingArchive}
          onClose={() => dialogs.setBrowsingArchive(null)}
        />
      )}
      {dialogs.creatingArchive && (
        <CreateArchiveDialog
          files={dialogs.creatingArchive}
          initialFolderId={folderDestination(filters.folder)}
          onClose={() => {
            dialogs.setCreatingArchive(null)
            onClosed('createArchive')
          }}
          onOpenArchive={(archive) =>
            ArchiveBrowserDialog.show(
              () => dialogs.setBrowsingArchive(archive),
              sameLibrary()
            )
          }
        />
      )}
      {dialogs.deletingFiles && (
        <DeleteFilesDialog
          files={dialogs.deletingFiles}
          // Deleted files leave the selection; the rest stay in it.
          onRemaining={(remaining) => {
            dialogs.setDeletingFiles(remaining)
            onSelectedFilesChange(remaining)
          }}
          onClose={() => {
            dialogs.setDeletingFiles(null)
            onClosed('delete')
          }}
        />
      )}
      {dialogs.taggingFiles && (
        <FileTagsDialog
          files={dialogs.taggingFiles}
          onClose={() => {
            dialogs.setTaggingFiles(null)
            onClosed('editTags')
          }}
          onChanged={(updated) => {
            dialogs.setTaggingFiles(updated)
            onSelectedFilesChange((current) =>
              current.map(
                (file) => updated.find((entry) => entry.id === file.id) || file
              )
            )
          }}
        />
      )}
      {dialogs.editingFiles && (
        <FilesSheet
          files={dialogs.editingFiles}
          onClose={() => {
            dialogs.setEditingFiles(null)
            onClosed('access')
          }}
          // The sheet holds the whole selection: what it changed, and
          // without the files that turned out to be gone.
          onChanged={(updated) => {
            dialogs.setEditingFiles(updated)
            onSelectedFilesChange(updated)
          }}
        />
      )}
    </>
  )
}

/** The search field with its Filter panel, and the Sort menu. */
export function LibraryToolbar({
  searchBox,
  searchInput,
  filters,
  tokens,
  fileTypes,
  placeholder,
  onSearch,
  onNarrow,
  onListed,
  onManageTags,
  onSortChange,
  onGroupChange,
  onBrowseByDate,
}: {
  searchBox: RefObject<HTMLDivElement | null>
  searchInput: RefObject<HTMLInputElement | null>
  filters: LibraryFilters
  tokens: readonly FilterToken[]
  fileTypes: readonly string[]
  placeholder: string
  onSearch: (words: string) => void
  onNarrow: ComponentProps<typeof FilterPanel>['onNarrow']
  onListed: (listed: boolean) => void
  onManageTags: () => void
  onSortChange: ComponentProps<typeof SortMenu>['onSortChange']
  onGroupChange: ComponentProps<typeof SortMenu>['onGroupChange']
  onBrowseByDate: ComponentProps<typeof SortMenu>['onBrowseByDate']
}) {
  const [filtering, setFiltering] = useState(false)
  return (
    <div className="flex items-start gap-2">
      <SearchField
        boxRef={searchBox}
        inputRef={searchInput}
        filters={filters}
        tokens={tokens}
        onSearch={onSearch}
        onNarrow={onNarrow}
        onListed={onListed}
        placeholder={placeholder}
      >
        <FilterPanel
          open={filtering}
          onOpenChange={setFiltering}
          anchor={searchBox}
          filters={filters}
          fileTypes={fileTypes}
          tokens={tokens}
          onNarrow={onNarrow}
          onManageTags={onManageTags}
        />
      </SearchField>
      <SortMenu
        sortBy={filters.sortBy}
        onSortChange={onSortChange}
        groupBy={filters.groupBy}
        onGroupChange={onGroupChange}
        onBrowseByDate={onBrowseByDate}
      />
    </div>
  )
}
