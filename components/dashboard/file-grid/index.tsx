import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'

import type { DashboardInitialLibrary } from '@/client/bootstrap'
import type { FileType } from '@/types/components/file'
import { useQueryClient } from '@tanstack/react-query'

import { isArchiveCandidate } from '@/components/archives/archive-utils'
import { FileCard } from '@/components/dashboard/file-card'
import type { BatchAction } from '@/components/dashboard/file-card/actions'
import { FilterPanel } from '@/components/dashboard/file-grid/filter-panel'
import {
  BATCH_DIALOGS,
  EmptyLibrary,
  LibraryActions,
  type LibraryDialog,
  LibraryDialogs,
  LibraryError,
  LibraryLightbox,
  LibraryLoading,
  SelectionBar,
} from '@/components/dashboard/file-grid/library-parts'
import { SearchField } from '@/components/dashboard/file-grid/search-field'
import { returnToSelectionBar } from '@/components/dashboard/file-grid/selection-focus'
import { SortMenu } from '@/components/dashboard/file-grid/sort-menu'
import { VirtualFiles } from '@/components/dashboard/file-grid/virtual-files'
import {
  ArchiveBrowserDialog,
  ImageLightbox,
  TagManager,
} from '@/components/dashboard/library-dialogs'
import { useManageTags } from '@/components/find/find-host'
import { FolderBrowser } from '@/components/folders/folder-browser'
import { PageHeader, pagePanelClassName } from '@/components/layout/page-header'

import {
  onViewImage,
  openFileSheet,
  setSheetFiles,
} from '@/lib/client/file-sheet'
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
  NOTHING_NARROWED,
  filterTokens,
  isNarrowed,
  knownFileTypes,
  nothingMatches,
  searchPrompt,
} from '@/lib/library/narrowing'
import { rememberServerTimeline } from '@/lib/library/timeline-memory'
import { allows } from '@/lib/permissions/actions'

import { SessionScoped, useAccountQuery } from '@/hooks/use-account-query'
import { useFileFilters } from '@/hooks/use-file-filters'
import { useFileLibraryPosition } from '@/hooks/use-file-library-position'
import { useFileTimeline } from '@/hooks/use-file-timeline'
import { useFolders } from '@/hooks/use-folders'
import { useFreshFileSelection } from '@/hooks/use-fresh-file-selection'
import { useImageGallery } from '@/hooks/use-image-gallery'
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
}) {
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
  return [timeline?.total ? files : NO_FILES, onVisibleFiles] as const
}

/** New filters clear the selection. */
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
  setDialog: (dialog: LibraryDialog) => void
) {
  return async (action: BatchAction) => {
    const { signal } = lifetime.current
    if (signal.aborted) return
    try {
      const files = await selection.refresh()
      if (!files || signal.aborted) return
      setSelectedFiles(files)
      // The dialog's code may still be on its way. It opens only if these
      // are still the selected files: choosing Done, other files or another
      // filter in the meantime withdraws the request.
      BATCH_DIALOGS[action].show(
        () => setDialog({ action, files }),
        () => !signal.aborted && selection.isCurrent()
      )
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
  const view = useEffectEvent((image: FileType) => {
    // Only one the library has loaded; another (from Find, or moved out of
    // this folder) opens on its own.
    if (!files.some(({ id }) => id === image.id)) return false
    ImageLightbox.show(() => open(image), sameLibrary())
    return true
  })
  useEffect(() => onViewImage<FileType>((image) => view(image)), [])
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

  const lifetime = useRequestLifetime()
  const client = useQueryClient()
  const { user, can } = usePermissions()
  // Search and links elsewhere can ask for a new tag: `?new=tag`.
  const manageTags = useManageTags()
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
  const refreshFiles = () => void libraryChanged(client)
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
  const [dialog, setDialog] = useState<LibraryDialog | null>(null)
  const [filtering, setFiltering] = useState(false)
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
    setDialog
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
  const knownTypes = knownFileTypes(fileTypes, filters.types)
  const narrowing = { tags, tagsLoading, fileTypes: knownTypes }
  // Every filter in effect, as the search field shows it.
  const tokens = filterTokens(filters, narrowing, new Date())
  /** A control that went with its change hands the keys to the search field. */
  const focusSearch = () =>
    (window.matchMedia('(pointer: coarse)').matches
      ? // A touch screen keeps its keyboard down.
        libraryHeading.current
      : searchInput.current
    )?.focus({ preventScroll: true })
  const view = libraryView({
    loading: isLoading,
    failed: error,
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
            <div className="flex items-start gap-2">
              <SearchField
                boxRef={searchBox}
                inputRef={searchInput}
                filters={filters}
                tokens={tokens}
                onSearch={setSearch}
                onNarrow={narrow}
                placeholder={searchPrompt(filters.folder, openFolder?.name)}
              >
                <FilterPanel
                  open={filtering}
                  onOpenChange={setFiltering}
                  anchor={searchBox}
                  filters={filters}
                  fileTypes={knownTypes}
                  tokens={tokens}
                  onNarrow={narrow}
                  onManageTags={() =>
                    TagManager.show(
                      () => setDialog({ action: 'manageTags' }),
                      sameLibrary()
                    )
                  }
                />
              </SearchField>
              <SortMenu
                sortBy={filters.sortBy}
                onSortChange={setSortBy}
                groupBy={filters.groupBy}
                onGroupChange={setGroupBy}
                onBrowseByDate={browseByDate}
              />
            </div>
          }
          actions={
            <LibraryActions
              user={user}
              selecting={selecting}
              hasFiles={files.length > 0}
              loading={isLoading}
              failed={error}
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
          empty={nothingMatches(filters, tokens.length)}
          onClear={() => {
            narrow(NOTHING_NARROWED)
            focusSearch()
          }}
          onAllFiles={() => setFolder(null)}
        />
      )}
      {view === 'files' && timeline && (
        <VirtualFiles
          library={library}
          timeline={timeline}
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
                isArchiveCandidate(file.name, file.mimeType)
                  ? () =>
                      ArchiveBrowserDialog.show(
                        () =>
                          setDialog({ action: 'browseArchive', archive: file }),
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
        dialog={dialog}
        onDialogChange={setDialog}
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
