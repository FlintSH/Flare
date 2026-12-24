import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import type { DashboardInitialLibrary } from '@/client/bootstrap'
import type { FileType } from '@/types/components/file'
import { useQueryClient } from '@tanstack/react-query'

import type { ArchiveFileRef } from '@/components/archives/archive-utils'
import { FileCard } from '@/components/dashboard/file-card'
import type { BatchAction } from '@/components/dashboard/file-card/actions'
import {
  EmptyLibrary,
  LibraryActions,
  LibraryDialogs,
  LibraryError,
  LibraryLightbox,
  LibraryLoading,
  LibraryToolbar,
  SelectionBar,
} from '@/components/dashboard/file-grid/library-parts'
import { returnToSelectionBar } from '@/components/dashboard/file-grid/selection-focus'
import { VirtualFiles } from '@/components/dashboard/file-grid/virtual-files'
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
import { useFindHost } from '@/components/find/find-host'
import { FolderBrowser } from '@/components/folders/folder-browser'
import { PageHeader, pagePanelClassName } from '@/components/layout/page-header'

import {
  onViewImage,
  openFileSheet,
  setSheetFiles,
} from '@/lib/client/file-sheet'
import { fileKind } from '@/lib/files/file-kind'
import {
  LIBRARY_LISTS,
  libraryChanged,
  onLibraryChange,
} from '@/lib/library/changes'
import {
  BATCH_LIMIT,
  type LibraryFilters,
  isDateOrder,
  librarySort,
} from '@/lib/library/contract'
import {
  type FilterToken,
  type Narrowing,
  filterTokens,
  isNarrowed,
  knownFileTypes,
  nothingMatches,
  searchPrompt,
  suggestFilters,
} from '@/lib/library/narrowing'
import { rememberServerTimeline } from '@/lib/library/timeline-memory'
import { allows } from '@/lib/permissions/actions'

import { SessionScoped, useAccountQuery } from '@/hooks/use-account-query'
import { useFileFilters } from '@/hooks/use-file-filters'
import { useFileLibraryPosition } from '@/hooks/use-file-library-position'
import { useFileTimeline } from '@/hooks/use-file-timeline'
import { useFolders } from '@/hooks/use-folders'
import { useFreshFileSelection } from '@/hooks/use-fresh-file-selection'
import { useHydrated } from '@/hooks/use-hydrated'
import { useImageGallery } from '@/hooks/use-image-gallery'
import { useMatchCount } from '@/hooks/use-match-count'
import { useNewIntent } from '@/hooks/use-new-intent'
import { usePermissions } from '@/hooks/use-permissions'
import {
  RequestLifetimeProvider,
  useRequestLifetime,
} from '@/hooks/use-request-lifetime'
import { useTags } from '@/hooks/use-tags'
import { toast } from '@/hooks/use-toast'

const consumedInitialLibraries = new WeakSet<DashboardInitialLibrary>()

export function FileGrid({
  initialLibrary,
}: {
  initialLibrary?: DashboardInitialLibrary
} = {}) {
  // Replacing an account or browser session discards every retained card,
  // selection, dialog, gallery and pending action together before rendering.
  return (
    <SessionScoped
      loading={<p role="status">Loading files…</p>}
      signedOut={<p role="status">Sign in to view your files.</p>}
    >
      {(scope) => (
        <AccountFileGrid scope={scope.key} initialLibrary={initialLibrary} />
      )}
    </SessionScoped>
  )
}

function AccountFileGrid({
  scope,
  initialLibrary,
}: {
  scope: string
  initialLibrary?: DashboardInitialLibrary
}) {
  const lifetime = useRequestLifetime()
  return (
    <RequestLifetimeProvider lifetime={lifetime}>
      <FileLibrary scope={scope} initialLibrary={initialLibrary} />
    </RequestLifetimeProvider>
  )
}

const NO_FILES: FileType[] = []

/**
 * The files on screen, as the grid reports them. A library with no files
 * has none on screen.
 */
function useVisibleFiles(
  timeline: { total: number } | null | undefined,
  recordPosition: (index: number) => void
) {
  const [files, setFiles] = useState<FileType[]>(NO_FILES)
  // Cleared once for each new timeline without files, as the grid that
  // reported them is gone.
  const [filesTimeline, setFilesTimeline] = useState(timeline)
  if (filesTimeline !== timeline) {
    setFilesTimeline(timeline)
    if (!timeline?.total && files.length) setFiles(NO_FILES)
  }
  const onVisibleFiles = useCallback(
    (visible: FileType[], firstIndex: number) => {
      if (visible.length) recordPosition(firstIndex)
      setFiles((previous) =>
        previous.length === visible.length &&
        previous.every((file, index) => file === visible[index])
          ? previous
          : visible
      )
    },
    [recordPosition]
  )
  return [files, onVisibleFiles] as const
}

/** The selected files, which new filters clear. */
function useSelectedFiles(filters: LibraryFilters) {
  const [selectedFiles, setSelectedFiles] = useState<FileType[]>([])
  const [selectionFilters, setSelectionFilters] = useState(filters)
  if (selectionFilters !== filters) {
    setSelectionFilters(filters)
    setSelectedFiles([])
  }
  const selectedIds = new Set(selectedFiles.map((file) => file.id))
  const toggleFile = (file: FileType) => {
    if (!selectedIds.has(file.id) && selectedFiles.length >= BATCH_LIMIT) {
      toast({
        title: `Select up to ${BATCH_LIMIT} files at a time`,
        description: 'Finish this action, then select more files.',
      })
      return
    }
    setSelectedFiles((current) =>
      current.some((entry) => entry.id === file.id)
        ? current.filter((entry) => entry.id !== file.id)
        : [...current, file]
    )
  }
  return { selectedFiles, setSelectedFiles, selectedIds, toggleFile }
}

/** Opens a selection action's dialog on the selected files, refreshed. */
function useOpenSelection(
  lifetime: ReturnType<typeof useRequestLifetime>,
  selection: ReturnType<typeof useFreshFileSelection>,
  setSelectedFiles: (files: FileType[]) => void,
  dialogs: ReturnType<typeof useLibraryDialogs>
) {
  return async (action: BatchAction) => {
    const { signal } = lifetime.current
    if (signal.aborted) return
    try {
      const fresh = await selection.refresh()
      if (!fresh || signal.aborted) return
      setSelectedFiles(fresh)
      // The dialog's code may still be on its way. It opens only if these
      // are still the selected files: choosing Done, other files or another
      // filter in the meantime withdraws the request.
      const stillSelected = () => !signal.aborted && selection.isCurrent()
      if (action === 'editTags')
        FileTagsDialog.show(() => dialogs.setTaggingFiles(fresh), stillSelected)
      if (action === 'move')
        MoveFilesDialog.show(() => dialogs.setMovingFiles(fresh), stillSelected)
      if (action === 'createArchive')
        CreateArchiveDialog.show(
          () => dialogs.setCreatingArchive(fresh),
          stillSelected
        )
      if (action === 'delete')
        DeleteFilesDialog.show(
          () => dialogs.setDeletingFiles(fresh),
          stillSelected
        )
      if (action === 'access')
        FilesSheet.show(() => dialogs.setEditingFiles(fresh), stillSelected)
    } catch (error) {
      if (signal.aborted) return
      toast({
        title: 'Couldn’t open selected files',
        description: error instanceof Error ? error.message : 'Try again.',
        variant: 'destructive',
      })
    }
  }
}

/**
 * What an empty library offers. Words that left a folder or a filter with
 * nothing are counted without them, so the way out leads to files: in the
 * whole library, and in a folder with filters on, in the folder alone.
 */
function useWayOut(
  filters: LibraryFilters,
  narrowing: Parameters<typeof suggestFilters>[2],
  tokens: readonly FilterToken[],
  nothing: boolean
) {
  // Words find files by what they say. When they find none and are a
  // filter's whole name (`today`), the empty library offers the filter.
  const named = suggestFilters(
    filters.search,
    filters,
    narrowing,
    new Date(),
    1
  )[0]
  const words = filters.search.trim()
  const lost =
    nothing && Boolean(words) && (tokens.length > 0 || Boolean(filters.folder))
  const inLibrary = useMatchCount(words, null, lost)
  const inFolder = useMatchCount(
    words,
    { folder: filters.folder },
    lost && tokens.length > 0 && Boolean(filters.folder)
  )
  // A filter the words name is a way out too, where it has files: it's
  // counted in this view, in the words' place.
  const naming = nothing && Boolean(words) && Boolean(named?.exact)
  const asFilter = useMatchCount(
    '',
    naming && named ? { ...filters, ...named.apply } : null,
    naming
  )
  const counting = inLibrary.counting || inFolder.counting || asFilter.counting
  const empty = nothingMatches(
    filters,
    tokens.length,
    named?.exact ? named : undefined,
    {
      library: inLibrary.total,
      folder: inFolder.total,
      named: asFilter.total,
    }
  )
  return { counting, empty }
}

/** Which of the library's dialogs are open, and on what. */
function useLibraryDialogs() {
  const [managingTags, setManagingTags] = useState(false)
  const [taggingFiles, setTaggingFiles] = useState<FileType[] | null>(null)
  const [movingFiles, setMovingFiles] = useState<FileType[] | null>(null)
  const [browsingArchive, setBrowsingArchive] = useState<ArchiveFileRef | null>(
    null
  )
  const [creatingArchive, setCreatingArchive] = useState<FileType[] | null>(
    null
  )
  const [deletingFiles, setDeletingFiles] = useState<FileType[] | null>(null)
  const [editingFiles, setEditingFiles] = useState<FileType[] | null>(null)
  return {
    managingTags,
    setManagingTags,
    taggingFiles,
    setTaggingFiles,
    movingFiles,
    setMovingFiles,
    browsingArchive,
    setBrowsingArchive,
    creatingArchive,
    setCreatingArchive,
    deletingFiles,
    setDeletingFiles,
    editingFiles,
    setEditingFiles,
  }
}

/** The file sheet's view of the library: its order, and its images. */
function useLibrarySheet(
  files: FileType[],
  open: (file: FileType) => void,
  sameLibrary: () => () => boolean
) {
  // An open sheet steps through the files on screen with the arrow keys,
  // and draws any of them at once.
  useEffect(() => setSheetFiles(files), [files])
  useEffect(() => () => setSheetFiles([]), [])
  // A file's sheet opens its picture here, in the viewer that steps through
  // the library's images.
  // Only one the library has loaded; another (from Find, or moved out of
  // this folder) opens on its own.
  const loaded = useRef<readonly FileType[]>(files)
  useEffect(() => {
    loaded.current = files
  }, [files])
  useEffect(
    () =>
      onViewImage<FileType>((image) => {
        if (!loaded.current.some(({ id }) => id === image.id)) return false
        ImageLightbox.show(() => open(image), sameLibrary())
        return true
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [open]
  )
}

/** Which of the library's states shows under its header. */
function libraryView({
  loading,
  failed,
  viewing,
  total,
}: {
  loading: boolean
  failed: boolean
  /** The image viewer is open over the files. */
  viewing: boolean
  total: number | undefined
}) {
  if (loading && !viewing) return 'loading'
  if (failed && !viewing) return 'error'
  if (total === 0) return 'empty'
  return total === undefined ? null : 'files'
}

function FileLibrary({
  scope,
  initialLibrary,
}: {
  scope: string
  initialLibrary?: DashboardInitialLibrary
}) {
  // Seed the server-prefetched timeline and initial page before `useFileTimeline`
  // runs its layout effect so visible cards and thumbnails start on frame 1.
  useLayoutEffect(() => {
    if (
      !initialLibrary ||
      initialLibrary.scope !== scope ||
      consumedInitialLibraries.has(initialLibrary)
    ) {
      return
    }
    consumedInitialLibraries.add(initialLibrary)
    const memoryKey = JSON.stringify([
      initialLibrary.scope,
      initialLibrary.query,
      initialLibrary.groupBy,
      initialLibrary.page,
      initialLibrary.limit,
    ])
    rememberServerTimeline(memoryKey, {
      scope: initialLibrary.scope,
      data: initialLibrary.timeline,
      pages: new Map(Object.entries(initialLibrary.pages)),
    })
  }, [scope, initialLibrary])

  const hydrated = useHydrated()
  const lifetime = useRequestLifetime()
  const client = useQueryClient()
  const { user, can } = usePermissions()
  // Search and links elsewhere can ask for a new tag: `?new=tag`.
  const { manageTags } = useFindHost()
  useNewIntent('tag', () => manageTags('new'), can('tags.manage'))
  const libraryHeading = useRef<HTMLHeadingElement>(null)
  const selectionBar = useRef<HTMLDivElement>(null)
  const searchBox = useRef<HTMLDivElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  // A library change, made here or anywhere else, reloads these files once;
  // the same change reloads the tag, folder and file type lists.
  useEffect(
    () => onLibraryChange(() => setRefreshKey((value) => value + 1)),
    []
  )
  const refreshFiles = useCallback(() => void libraryChanged(client), [client])
  const fileTypes = useAccountQuery<{ types?: unknown }>(
    LIBRARY_LISTS.fileTypes,
    '/api/files/types',
    // Suggestions are optional; the library stays searchable without them.
    { retry: false }
  ).data?.types
  // What opens the date dialog, while the library is in date order and long
  // enough to browse that way.
  const [browseByDate, setBrowseByDate] = useState<(() => void) | null>(null)
  const onBrowseByDate = useCallback(
    (open: (() => void) | null) => setBrowseByDate(() => open),
    []
  )
  const dialogs = useLibraryDialogs()
  const [selecting, setSelecting] = useState(false)
  const { tags, loading: tagsLoading } = useTags()
  const {
    folders,
    loading: foldersLoading,
    error: foldersError,
    reload: reloadFolders,
  } = useFolders()
  const {
    filters,
    pathname,
    urlQuery,
    narrow,
    setFolder,
    setTag,
    setSearch,
    setSortBy,
    setGroupBy,
  } = useFileFilters()
  const { selectedFiles, setSelectedFiles, selectedIds, toggleFile } =
    useSelectedFiles(filters)
  const clearSelection = () => setSelectedFiles([])
  const { position: anchorIndex, record: recordPosition } =
    useFileLibraryPosition(filters, pathname, urlQuery, refreshFiles, scope)
  const library = useFileTimeline(filters, refreshKey, scope)
  const selection = useFreshFileSelection(selectedFiles, [scope, filters])
  /**
   * For a dialog whose code may arrive after the click: whether the library
   * the click was made in is still on the page, which it isn't once the
   * account changes.
   */
  const sameLibrary = () => {
    const { signal } = lifetime.current
    return () => !signal.aborted
  }
  const openSelection = useOpenSelection(
    lifetime,
    selection,
    setSelectedFiles,
    dialogs
  )
  const { timeline, isLoading, error } = library
  const [files, onVisibleFiles] = useVisibleFiles(timeline, recordPosition)
  const {
    gallery,
    open,
    close,
    move,
    setIndex,
    navigationPending,
    navigationStale,
  } = useImageGallery(filters, files, refreshKey)
  useLibrarySheet(files, open, sameLibrary)
  const openFolder = folders.find((folder) => folder.id === filters.folder)
  // The tags and types a filter can name.
  const knownTypes = useMemo(
    () => knownFileTypes(fileTypes, filters.types),
    [fileTypes, filters.types]
  )
  const narrowing = useMemo(
    () => ({ tags, tagsLoading, fileTypes: knownTypes }),
    [tags, tagsLoading, knownTypes]
  )
  // Every filter in effect, as the search field shows it.
  const tokens = useMemo(
    () =>
      // Dates are named in the reader's time zone, which the server lacks.
      filterTokens(filters, narrowing, hydrated ? new Date() : null),
    [filters, narrowing, hydrated]
  )
  const { counting, empty } = useWayOut(
    filters,
    narrowing,
    tokens,
    timeline?.total === 0
  )
  // While the field's list is open, the ways out are its rows: the empty
  // library's button, often one of them, waits for the list to be put away.
  const [listOpen, setListOpen] = useState(false)
  /** A control that went with its change hands the keys to the search field. */
  const focusSearch = () =>
    (window.matchMedia('(pointer: coarse)').matches
      ? // A touch screen keeps its keyboard down.
        libraryHeading.current
      : searchInput.current
    )?.focus({ preventScroll: true })
  const view = libraryView({
    loading: isLoading || counting,
    failed: Boolean(error),
    viewing: Boolean(gallery),
    total: timeline?.total,
  })

  return (
    <div className="space-y-6">
      <section
        aria-label="Find and filter files"
        className={pagePanelClassName}
      >
        <PageHeader
          className="mb-4 border-0 pb-0"
          actionsBesideTitle
          headingRef={libraryHeading}
          title="Your files"
          // One field holds everything that narrows the library: the words,
          // and each filter as a token. The order follows it.
          toolbar={
            <LibraryToolbar
              searchBox={searchBox}
              searchInput={searchInput}
              filters={filters}
              tokens={tokens}
              fileTypes={knownTypes}
              placeholder={searchPrompt(filters.folder, openFolder?.name)}
              onSearch={setSearch}
              onNarrow={narrow}
              onListed={setListOpen}
              onManageTags={() =>
                TagManager.show(
                  () => dialogs.setManagingTags(true),
                  sameLibrary()
                )
              }
              onSortChange={setSortBy}
              onGroupChange={setGroupBy}
              onBrowseByDate={browseByDate}
            />
          }
          actions={
            <LibraryActions
              user={user}
              selecting={selecting}
              hasFiles={files.length > 0}
              loading={isLoading}
              failed={Boolean(error)}
              total={timeline?.total}
              onToggleSelecting={() => {
                setSelecting(!selecting)
                clearSelection()
              }}
              onRefresh={refreshFiles}
            />
          }
        />
        <FolderBrowser
          folders={folders}
          value={filters.folder ?? null}
          onChange={setFolder}
          loading={foldersLoading}
          error={foldersError}
          onRetry={() => void reloadFolders()}
        />
      </section>

      {selecting && (
        <SelectionBar
          barRef={selectionBar}
          user={user}
          files={files}
          selectedFiles={selectedFiles}
          onSelectedFilesChange={setSelectedFiles}
          libraryLoading={isLoading}
          refreshing={selection.loading}
          onAction={(action) => void openSelection(action)}
          onDone={() => {
            setSelecting(false)
            clearSelection()
          }}
        />
      )}

      {view === 'loading' && <LibraryLoading />}
      {view === 'error' && <LibraryError onRetry={refreshFiles} />}
      {view === 'empty' && (
        <EmptyLibrary
          filters={filters}
          narrowed={isNarrowed(filters)}
          tags={tags}
          user={user}
          empty={empty}
          listOpen={listOpen}
          onWayOut={(changes: Narrowing) => {
            narrow(changes)
            focusSearch()
          }}
          onAllFiles={() => setFolder(null)}
        />
      )}
      {view === 'files' && (
        <VirtualFiles
          library={library}
          selectionBarRef={selectionBar}
          onBrowseByDate={onBrowseByDate}
          initialIndex={anchorIndex.current}
          chronological={isDateOrder(librarySort(filters.sortBy))}
          onVisibleFiles={onVisibleFiles}
          onRefresh={refreshFiles}
          renderFile={(file) => (
            <FileCard
              key={`${file.id}:${refreshKey}`}
              file={file}
              onDelete={(id) => {
                setSelectedFiles((current) =>
                  current.filter((entry) => entry.id !== id)
                )
                refreshFiles()
              }}
              onBrowseArchive={
                fileKind(file).kind === 'archive'
                  ? () =>
                      ArchiveBrowserDialog.show(
                        () => dialogs.setBrowsingArchive(file),
                        sameLibrary()
                      )
                  : undefined
              }
              // A file's tags are edited in its sheet, like everything else
              // about it; the tags dialog is for several files at once.
              onEditTags={() => openFileSheet(file.id)}
              folder={
                // Inside a folder, every card would repeat the open folder.
                file.folderId === filters.folder
                  ? undefined
                  : folders.find((folder) => folder.id === file.folderId)
              }
              onFolderSelect={setFolder}
              onTagSelect={setTag}
              selected={selectedIds.has(file.id)}
              onSelect={selecting ? () => toggleFile(file) : undefined}
            />
          )}
        />
      )}
      <LibraryDialogs
        dialogs={dialogs}
        filters={filters}
        onTagDeleted={(id) => {
          if (filters.tag === id) setTag(null)
        }}
        // The selection stays for the next action; the keys go back to
        // the bar, not to the page.
        onClosed={(action) =>
          returnToSelectionBar(selectionBar.current, action)
        }
        onSelectedFilesChange={setSelectedFiles}
        sameLibrary={sameLibrary}
      />
      {gallery && (
        <LibraryLightbox
          gallery={gallery}
          onIndexChange={setIndex}
          onClose={close}
          onMove={(step) => void move(step)}
          navigationPending={navigationPending}
          navigationStale={navigationStale}
          fallbackFocusRef={libraryHeading}
          canCopyLink={allows(user, 'shareFiles')}
        />
      )}
    </div>
  )
}
