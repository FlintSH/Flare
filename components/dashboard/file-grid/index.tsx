import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import Link from 'next/link'

import type { FileType } from '@/types/components/file'
import { useQueryClient } from '@tanstack/react-query'
import { format } from 'date-fns'
import {
  AlertCircle,
  CheckSquare,
  FolderOpen,
  RefreshCw,
  SearchX,
  Upload,
} from 'lucide-react'

import {
  type ArchiveFileRef,
  isArchiveCandidate,
} from '@/components/archives/archive-utils'
import { FileCard } from '@/components/dashboard/file-card'
import {
  BATCH_ACTIONS,
  type BatchAction,
  FILE_ACTIONS,
  fileActionAllowed,
} from '@/components/dashboard/file-card/actions'
import { FileCardSkeleton } from '@/components/dashboard/file-grid/file-card-skeleton'
import { FilterPanel } from '@/components/dashboard/file-grid/filter-panel'
import { SearchField } from '@/components/dashboard/file-grid/search-field'
import { SortMenu } from '@/components/dashboard/file-grid/sort-menu'
import { VirtualFiles } from '@/components/dashboard/file-grid/virtual-files'
import {
  ArchiveBrowserDialog,
  CreateArchiveDialog,
  FileTagsDialog,
  ImageLightbox,
  MoveFilesDialog,
  TagManager,
} from '@/components/dashboard/library-dialogs'
import { FolderBrowser } from '@/components/folders/folder-browser'
import { PageHeader, pagePanelClassName } from '@/components/layout/page-header'
import { Button } from '@/components/ui/button'

import {
  onViewImage,
  openFileSheet,
  setSheetOrder,
} from '@/lib/client/file-sheet'
import { fileUrls } from '@/lib/files/urls'
import {
  LIBRARY_LISTS,
  libraryChanged,
  onLibraryChange,
} from '@/lib/library/changes'
import {
  BATCH_LIMIT,
  UNFILED,
  UNTAGGED,
  folderDestination,
  isDateOrder,
  librarySort,
  uploadHref,
} from '@/lib/library/contract'
import {
  filterTokens,
  isNarrowed,
  knownFileTypes,
  nothingMatches,
  searchPrompt,
  suggestFilters,
} from '@/lib/library/narrowing'
import { allows } from '@/lib/permissions/actions'
import type { PermissionSubject } from '@/lib/permissions/catalog'

import { SessionScoped, useAccountQuery } from '@/hooks/use-account-query'
import { useFileFilters } from '@/hooks/use-file-filters'
import { useFileLibraryPosition } from '@/hooks/use-file-library-position'
import { useFileTimeline } from '@/hooks/use-file-timeline'
import { useFolders } from '@/hooks/use-folders'
import { useFreshFileSelection } from '@/hooks/use-fresh-file-selection'
import { useHydrated } from '@/hooks/use-hydrated'
import { useImageGallery } from '@/hooks/use-image-gallery'
import { useMatchCount } from '@/hooks/use-match-count'
import { usePermissions } from '@/hooks/use-permissions'
import {
  RequestLifetimeProvider,
  useRequestLifetime,
} from '@/hooks/use-request-lifetime'
import { useTags } from '@/hooks/use-tags'
import { toast } from '@/hooks/use-toast'

/** What each selection action opens. */
const BATCH_DIALOGS: Record<BatchAction, { preload: () => void }> = {
  editTags: FileTagsDialog,
  move: MoveFilesDialog,
  createArchive: CreateArchiveDialog,
}

function emptyFolderHint(user: PermissionSubject | null | undefined) {
  const upload = allows(user, ['uploadFiles', 'fileIntoFolder'])
  const move = allows(user, 'moveFiles')
  if (upload && move)
    return 'Upload here, or move existing files from their menu or a selection in All files.'
  if (upload) return 'Upload here to add files.'
  if (move)
    return 'Move existing files here from their menu or a selection in All files.'
  return 'Your role can’t add files to folders.'
}

export function FileGrid() {
  // Replacing an account or browser session discards every retained card,
  // selection, dialog, gallery and pending action together before rendering.
  return (
    <SessionScoped
      loading={<p role="status">Loading files…</p>}
      signedOut={<p role="status">Sign in to view your files.</p>}
    >
      {(scope) => <AccountFileGrid scope={scope.key} />}
    </SessionScoped>
  )
}

function AccountFileGrid({ scope }: { scope: string }) {
  const lifetime = useRequestLifetime()
  return (
    <RequestLifetimeProvider lifetime={lifetime}>
      <FileLibrary scope={scope} />
    </RequestLifetimeProvider>
  )
}

function FileLibrary({ scope }: { scope: string }) {
  const hydrated = useHydrated()
  const lifetime = useRequestLifetime()
  const client = useQueryClient()
  const { user } = usePermissions()
  const libraryHeading = useRef<HTMLHeadingElement>(null)
  const selectionBar = useRef<HTMLDivElement>(null)
  const searchBox = useRef<HTMLDivElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const [files, setFiles] = useState<FileType[]>([])
  const [selectedFiles, setSelectedFiles] = useState<FileType[]>([])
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
  const [managingTags, setManagingTags] = useState(false)
  const [filtering, setFiltering] = useState(false)
  // What opens the date dialog, while the library is in date order and long
  // enough to browse that way.
  const [browseByDate, setBrowseByDate] = useState<(() => void) | null>(null)
  const onBrowseByDate = useCallback(
    (open: (() => void) | null) => setBrowseByDate(() => open),
    []
  )
  const [taggingFiles, setTaggingFiles] = useState<FileType[] | null>(null)
  const [movingFiles, setMovingFiles] = useState<FileType[] | null>(null)
  const [browsingArchive, setBrowsingArchive] = useState<ArchiveFileRef | null>(
    null
  )
  const [creatingArchive, setCreatingArchive] = useState<FileType[] | null>(
    null
  )
  const [selecting, setSelecting] = useState(false)
  const selectedIds = selectedFiles.map((file) => file.id)
  const allVisibleSelected =
    files.length > 0 && files.every((file) => selectedIds.includes(file.id))
  const someVisibleSelected = files.some((file) =>
    selectedIds.includes(file.id)
  )
  // "Select visible files" shows a dash when only some are selected. Set
  // after every render: a click clears the browser's flag even when the
  // selection, and so the values here, stay the same (at the batch limit).
  const selectVisibleRef = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    if (selectVisibleRef.current)
      selectVisibleRef.current.indeterminate =
        !allVisibleSelected && someVisibleSelected
  })
  const clearSelection = () => setSelectedFiles([])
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
  const openSelection = async (action: BatchAction) => {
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
        FileTagsDialog.show(() => setTaggingFiles(fresh), stillSelected)
      if (action === 'move')
        MoveFilesDialog.show(() => setMovingFiles(fresh), stillSelected)
      if (action === 'createArchive')
        CreateArchiveDialog.show(() => setCreatingArchive(fresh), stillSelected)
    } catch (error) {
      if (signal.aborted) return
      toast({
        title: 'Couldn’t open selected files',
        description:
          error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      })
    }
  }
  const { timeline, isLoading, error } = library
  useEffect(() => {
    if (!timeline?.total) setFiles((current) => (current.length ? [] : current))
  }, [timeline])
  const total = timeline?.total ?? 0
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
  const toggleFile = (file: FileType) => {
    if (!selectedIds.includes(file.id) && selectedFiles.length >= BATCH_LIMIT) {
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
  const {
    gallery,
    open,
    close,
    move,
    setIndex,
    navigationPending,
    navigationStale,
  } = useImageGallery(filters, files, refreshKey)
  // An open sheet steps through the files on screen with the arrow keys.
  useEffect(() => setSheetOrder(files.map(({ id }) => id)), [files])
  useEffect(() => () => setSheetOrder([]), [])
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
  const hasActiveFilters = isNarrowed(filters)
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
  // Words find files by what they say. When they find none and are a
  // filter's whole name (`today`), the empty library offers the filter.
  const named = suggestFilters(
    filters.search,
    filters,
    narrowing,
    new Date(),
    1
  )[0]
  // Words that left a folder or a filter with nothing are counted without
  // them, so the way out the empty library offers leads to files: in the
  // whole library, and in a folder with filters on, in the folder alone.
  const words = filters.search.trim()
  const lost =
    timeline?.total === 0 &&
    Boolean(words) &&
    (tokens.length > 0 || Boolean(filters.folder))
  const inLibrary = useMatchCount(words, null, lost)
  const inFolder = useMatchCount(
    words,
    { folder: filters.folder },
    lost && tokens.length > 0 && Boolean(filters.folder)
  )
  // A filter the words name is a way out too, where it has files: it's
  // counted in this view, in the words' place.
  const naming =
    timeline?.total === 0 && Boolean(words) && Boolean(named?.exact)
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
  const activeTagName =
    filters.tag === UNTAGGED
      ? 'Untagged'
      : tags.find((tag) => tag.id === filters.tag)?.name || 'Selected tag'
  // A tag with no files anywhere: in a folder, the tag may have files
  // elsewhere, and that is a filter that found nothing here.
  const onlyTagFilter =
    !!filters.tag &&
    !filters.folder &&
    !filters.search &&
    !filters.types.length &&
    !filters.visibility.length &&
    !filters.dateFrom &&
    !filters.dateTo

  useEffect(() => {
    setSelectedFiles([])
  }, [filters])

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
                onListed={setListOpen}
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
                    TagManager.show(() => setManagingTags(true), sameLibrary())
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
            <>
              <Button
                variant="ghost"
                size="sm"
                className="h-8 gap-1.5 px-2"
                disabled={
                  (!selecting && !files.length) ||
                  !BATCH_ACTIONS.some((action) =>
                    fileActionAllowed(user, action)
                  )
                }
                onClick={() => {
                  setSelecting(!selecting)
                  clearSelection()
                }}
                aria-pressed={selecting}
                aria-label={
                  selecting ? 'Finish selecting files' : 'Select files'
                }
              >
                <CheckSquare className="h-4 w-4" />
                <span className="hidden sm:inline">
                  {selecting ? 'Done' : 'Select'}
                </span>
              </Button>
              <span
                role="status"
                aria-live="polite"
                className="text-xs text-muted-foreground"
              >
                {isLoading
                  ? 'Loading…'
                  : error
                    ? 'Unavailable'
                    : `${total.toLocaleString()} ${total === 1 ? 'file' : 'files'}`}
              </span>
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8"
                aria-label="Refresh files"
                disabled={isLoading}
                onClick={refreshFiles}
              >
                <RefreshCw
                  className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`}
                />
              </Button>
            </>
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
        <div
          ref={selectionBar}
          aria-busy={selection.loading}
          className="sticky top-24 z-30 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-border bg-overlay px-4 py-3 shadow-lg shadow-black/20 dark:shadow-black/60"
        >
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="h-4 w-4 accent-primary"
              checked={allVisibleSelected}
              ref={selectVisibleRef}
              disabled={isLoading || !files.length}
              onChange={(event) =>
                setSelectedFiles((current) =>
                  event.target.checked
                    ? [
                        ...current,
                        ...files.filter(
                          (file) =>
                            !current.some((entry) => entry.id === file.id)
                        ),
                      ].slice(0, BATCH_LIMIT)
                    : current.filter(
                        (file) => !files.some((entry) => entry.id === file.id)
                      )
                )
              }
            />
            Select visible files
          </label>
          <span className="text-xs text-muted-foreground" role="status">
            {selectedIds.length} selected · up to {BATCH_LIMIT}
            {selection.loading && ' · Refreshing selection…'}
          </span>
          {/* Phones lay the actions out in two equal columns, so wrapped
              rows share their edges. */}
          <div className="grid w-full grid-cols-2 gap-2 sm:ml-auto sm:flex sm:w-auto sm:flex-wrap sm:items-center">
            {BATCH_ACTIONS.map((action) => {
              if (!fileActionAllowed(user, action)) return null
              const { icon: Icon, batch } = FILE_ACTIONS[action]
              return (
                <Button
                  key={action}
                  size="sm"
                  variant="outline"
                  disabled={
                    !selectedIds.length || isLoading || selection.loading
                  }
                  onClick={() => void openSelection(action)}
                  // Fetched while the pointer travels to the button.
                  onPointerEnter={BATCH_DIALOGS[action].preload}
                  onFocus={BATCH_DIALOGS[action].preload}
                >
                  <Icon className="mr-2 h-4 w-4" />
                  {batch}
                </Button>
              )
            })}
            {/* The bar stays in view while the header scrolls away. */}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setSelecting(false)
                clearSelection()
              }}
            >
              Done
            </Button>
          </div>
        </div>
      )}

      {(isLoading || counting) && !gallery ? (
        <div
          aria-busy="true"
          aria-label="Loading files"
          className="grid gap-4"
          style={{
            gridTemplateColumns:
              'repeat(auto-fit, minmax(min(240px, calc((100% - 16px) / 2)), 1fr))',
          }}
        >
          {Array.from({ length: 8 }, (_, index) => (
            <FileCardSkeleton key={index} />
          ))}
        </div>
      ) : error && !gallery ? (
        <div className="flex min-h-64 flex-col items-center justify-center rounded-xl border border-border/60 bg-panel p-6 text-center">
          <div className="mb-4 rounded-xl bg-destructive/10 p-3 text-destructive">
            <AlertCircle className="h-7 w-7" />
          </div>
          <h2 className="text-xl font-semibold">Couldn’t load your files</h2>
          <p className="mb-6 mt-2 max-w-sm text-sm leading-6 text-muted-foreground">
            Check your connection and try again. Your search and filters are
            saved.
          </p>
          <Button onClick={refreshFiles}>
            <RefreshCw className="mr-2 h-4 w-4" />
            Try again
          </Button>
        </div>
      ) : timeline?.total === 0 ? (
        <div className="flex min-h-64 flex-col items-center justify-center rounded-xl border border-dashed border-border/60 bg-panel p-6 text-center">
          <div className="mb-4 rounded-xl bg-primary/10 p-3 text-primary">
            {hasActiveFilters ? (
              <SearchX className="h-7 w-7" />
            ) : (
              <FolderOpen className="h-7 w-7" />
            )}
          </div>
          <h2 className="max-w-full break-words text-xl font-semibold">
            {onlyTagFilter
              ? filters.tag === UNTAGGED
                ? 'Every file has a tag'
                : `No files tagged “${activeTagName}” yet`
              : hasActiveFilters
                ? empty.title
                : filters.folder === UNFILED
                  ? 'Everything has a home'
                  : filters.folder
                    ? 'No files in this folder yet'
                    : 'No files uploaded'}
          </h2>
          {/* A search or filter that found nothing says so, and offers the
              one way out: no sentence between the two. A tag with no files
              yet says how it gets some, to someone who can tag. */}
          {(onlyTagFilter &&
            filters.tag !== UNTAGGED &&
            allows(user, 'tagFiles')) ||
          !hasActiveFilters ? (
            <p className="mb-6 mt-2 max-w-sm text-sm leading-6 text-muted-foreground">
              {onlyTagFilter
                ? 'Add this tag from a file’s menu, select several files, or give it an automatic rule in Manage tags.'
                : filters.folder === UNFILED
                  ? 'All your files are organized into folders. You can always find them in All files.'
                  : filters.folder
                    ? emptyFolderHint(user)
                    : 'Upload your first file to get started.'}
            </p>
          ) : (
            <div className="h-5" />
          )}
          {hasActiveFilters ? (
            <Button
              variant="outline"
              className={listOpen ? 'invisible' : undefined}
              onClick={() => {
                narrow(empty.changes)
                focusSearch()
              }}
            >
              {empty.action}
            </Button>
          ) : filters.folder === UNFILED ? (
            <Button variant="outline" onClick={() => setFolder(null)}>
              All files
            </Button>
          ) : (
            allows(
              user,
              filters.folder ? ['uploadFiles', 'fileIntoFolder'] : 'uploadFiles'
            ) && (
              <Button asChild>
                <Link href={uploadHref(filters.folder)}>
                  <Upload className="mr-2 h-4 w-4" />
                  {filters.folder ? 'Upload here' : 'Upload your first file'}
                </Link>
              </Button>
            )
          )}
        </div>
      ) : (
        timeline && (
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
                  isArchiveCandidate(file.name, file.mimeType)
                    ? () =>
                        ArchiveBrowserDialog.show(
                          () => setBrowsingArchive(file),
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
                selected={selectedIds.includes(file.id)}
                onSelect={selecting ? () => toggleFile(file) : undefined}
              />
            )}
          />
        )
      )}
      <TagManager
        open={managingTags}
        onOpenChange={setManagingTags}
        onDeleted={(id) => {
          if (filters.tag === id) setTag(null)
        }}
      />
      {movingFiles && (
        <MoveFilesDialog
          files={movingFiles}
          onClose={() => {
            setMovingFiles(null)
            clearSelection()
          }}
        />
      )}
      {browsingArchive && (
        <ArchiveBrowserDialog
          key={browsingArchive.id}
          file={browsingArchive}
          onClose={() => setBrowsingArchive(null)}
        />
      )}
      {creatingArchive && (
        <CreateArchiveDialog
          files={creatingArchive}
          initialFolderId={folderDestination(filters.folder)}
          onClose={() => {
            setCreatingArchive(null)
            clearSelection()
          }}
          onOpenArchive={(archive) =>
            ArchiveBrowserDialog.show(
              () => setBrowsingArchive(archive),
              sameLibrary()
            )
          }
        />
      )}
      {taggingFiles && (
        <FileTagsDialog
          files={taggingFiles}
          onClose={() => {
            setTaggingFiles(null)
            clearSelection()
          }}
          onChanged={(updated) => {
            setTaggingFiles(updated)
            setSelectedFiles((current) =>
              current.map(
                (file) => updated.find((entry) => entry.id === file.id) || file
              )
            )
          }}
        />
      )}
      {gallery && (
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
          onIndexChange={setIndex}
          onClose={close}
          fallbackFocusRef={libraryHeading}
          onPrevious={() => void move(-1)}
          onNext={() => void move(1)}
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
          canCopyLink={allows(user, 'shareFiles')}
        />
      )}
    </div>
  )
}
