'use client'

import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from 'react'

import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'

import {
  AlertCircle,
  Ban,
  ChevronRight,
  Copy,
  EyeOff,
  Folder,
  FolderPlus,
  LayoutGrid,
  List,
  ListX,
  Loader2,
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  RotateCw,
  Share2,
  Upload,
  WifiOff,
} from 'lucide-react'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Progress } from '@/components/ui/progress'

import { copyText } from '@/lib/client/clipboard'
import { handOff, onHandoff, takeHandoff } from '@/lib/client/handoff'
import { claimPaste } from '@/lib/client/paste-claim'
import { apiRequest } from '@/lib/client/request'
import { folderDestination, libraryHref } from '@/lib/library/contract'
import { loneLink } from '@/lib/paste/insights'
import { expiryLabel, pinnedUploadOptions } from '@/lib/uploads/choices'
import { namePastedFile, pasteBelongsElsewhere } from '@/lib/uploads/clipboard'
import {
  type DropSnapshot,
  captureDropSnapshot,
} from '@/lib/uploads/drop-entries'
import type { IngestSettings } from '@/lib/uploads/ingest'
import { type LinkFormat, formatLink } from '@/lib/uploads/link-formats'
import type { SavedUploadSettings } from '@/lib/uploads/saved-settings'
import type { PauseState, TrayFile, UploadTray } from '@/lib/uploads/tray'
import { cn, formatBytes } from '@/lib/utils'

import { useHydrated } from '@/hooks/use-hydrated'
import { usePermissions } from '@/hooks/use-permissions'
import { useToast } from '@/hooks/use-toast'
import { useUploadTray } from '@/hooks/use-upload-tray'

import {
  type BatchSummary,
  type StatusFilter,
  VIRTUAL_LIST_THRESHOLD,
  type ViewMode,
  batchStatus,
  batchSummary,
  copyLabelFor,
  deriveBatchViewState,
  filesLabel,
  filterTrayFiles,
  linksLabel,
} from './batch-summary'
import { LinkFormatMenu, useLinkFormat } from './link-format'
import { UploadOptionsBar } from './options-bar'
import { type TrayItemProps, TrayTile } from './tray-tile'
import { UploadTips, type UploadTipsShown } from './upload-tips'
import { useUploadIngestion } from './use-upload-ingestion'
import { useUploadOptions } from './use-upload-options'
import { VirtualTrayList } from './virtual-tray-list'

/** Where a field, a selection or an open dialog or menu owns a copy. */
function copyBelongsElsewhere(event: ClipboardEvent) {
  if (pasteBelongsElsewhere(event.target)) return true
  if (pasteBelongsElsewhere(document.activeElement)) return true
  if (
    document.querySelector(
      ':is([role="dialog"], [role="alertdialog"], [role="menu"]):not([data-state="closed"])'
    )
  )
    return true
  const selection = window.getSelection()
  return !!selection && !selection.isCollapsed && !!selection.toString()
}

/** The library's card grid, a little denser. */
const tileGrid = 'grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4'

const textFileName = (file: TrayFile) => file.result?.name ?? file.name

/** The links of these files in a format, one per line. */
const textFor = (rows: readonly TrayFile[], format: LinkFormat) =>
  rows
    .filter((row) => row.result)
    .map((row) =>
      formatLink(format, {
        link: row.result!.link,
        name: textFileName(row),
        type: row.type,
      })
    )
    .join('\n')

type UploadOptions = ReturnType<typeof useUploadOptions>

/** What a file dropped now is uploaded as, or why it has to wait. */
function uploadSettings(
  options: UploadOptions,
  savedProfileId: string | null
): IngestSettings {
  if (options.problem) return { held: options.problem }
  if (options.pending) return { held: 'Checking the folder…' }
  const { effective, choices, can: allowed, profiles } = options
  const profileId =
    allowed.chooseProfile && choices.profileId === undefined
      ? profiles.data
        ? profiles.data.defaultProfileId
        : savedProfileId
      : choices.profileId
  const selected = options.folders.selected
  return {
    options: pinnedUploadOptions(
      { ...choices, profileId, password: options.options.password ?? '' },
      effective,
      { share: allowed.share, tag: allowed.tag, folder: allowed.chooseFolder }
    ),
    outcome: {
      visibility: effective.visibility,
      expires:
        effective.expiry.kind === 'never'
          ? null
          : expiryLabel(effective.expiry, effective.expiryAction),
      password: options.passwordSet,
      folder: selected ? { id: selected.id, name: selected.name } : null,
    },
  }
}

/** Whether a component is still mounted, for work that finishes later. */
function useMounted() {
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  return mounted
}

/** Files or folders dropped anywhere on the page; whether some are being dragged now. */
function useDropAnywhere(onSnapshot: (snapshot: DropSnapshot) => void) {
  const [dragging, setDragging] = useState(false)
  const handleDrop = useEffectEvent((snapshot: DropSnapshot) =>
    onSnapshot(snapshot)
  )
  useEffect(() => {
    let depth = 0
    const carriesFiles = (event: DragEvent) =>
      Array.from(event.dataTransfer?.types ?? []).includes('Files')
    const enter = (event: DragEvent) => {
      if (!carriesFiles(event)) return
      depth += 1
      setDragging(true)
    }
    const leave = (event: DragEvent) => {
      if (!carriesFiles(event)) return
      depth = Math.max(0, depth - 1)
      if (!depth) setDragging(false)
    }
    const over = (event: DragEvent) => {
      if (carriesFiles(event)) event.preventDefault()
    }
    const drop = (event: DragEvent) => {
      if (!carriesFiles(event)) return
      event.preventDefault()
      depth = 0
      setDragging(false)
      handleDrop(captureDropSnapshot(event.dataTransfer))
    }
    document.addEventListener('dragenter', enter)
    document.addEventListener('dragleave', leave)
    document.addEventListener('dragover', over)
    document.addEventListener('drop', drop)
    return () => {
      document.removeEventListener('dragenter', enter)
      document.removeEventListener('dragleave', leave)
      document.removeEventListener('dragover', over)
      document.removeEventListener('drop', drop)
    }
  }, [])
  return dragging
}

/**
 * Ctrl/⌘+V adds copied files and screenshots; text and links are offered
 * to the tool they belong to.
 */
function usePasteAnywhere(add: (selected: readonly File[]) => void) {
  const { can } = usePermissions()
  const { toast } = useToast()
  const router = useRouter()
  const canPaste = can('pastes.create')
  const canShorten = can('links.create')
  useEffect(() => {
    const paste = (event: ClipboardEvent) => {
      if (pasteBelongsElsewhere(event.target)) return
      const pasted = Array.from(event.clipboardData?.files ?? [])
      if (pasted.length) {
        event.preventDefault()
        const now = new Date()
        add(pasted.map((file) => namePastedFile(file, now)))
        return
      }
      const text = event.clipboardData?.getData('text/plain') ?? ''
      if (!text.trim()) return
      const link = loneLink(text)
      if (link && canShorten) {
        event.preventDefault()
        toast({
          title: 'That’s a link, not a file',
          action: (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                handOff({ kind: 'link', url: link })
                router.push('/dashboard/urls')
              }}
            >
              Shorten it
            </Button>
          ),
        })
      } else if (!link && canPaste) {
        event.preventDefault()
        toast({
          title: 'That’s text, not a file',
          action: (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                handOff({ kind: 'text', text })
                router.push('/dashboard/paste')
              }}
            >
              Make a paste
            </Button>
          ),
        })
      }
    }
    const release = claimPaste()
    document.addEventListener('paste', paste)
    return () => {
      release()
      document.removeEventListener('paste', paste)
    }
  }, [add, canPaste, canShorten, router, toast])
}

/** Keeps the browser tab title synced with upload progress or paused state. */
function useTabTitleProgress(
  going: boolean,
  isPaused: boolean,
  sent: number,
  total: number
) {
  const pct = total > 0 ? Math.min(99, Math.floor((sent / total) * 100)) : 0
  useEffect(() => {
    if ((!going && !isPaused) || !total) return
    const title = document.title
    document.title = isPaused ? `Paused · ${title}` : `${pct}% · ${title}`
    return () => {
      document.title = title
    }
  }, [going, isPaused, pct, total])
}

/** Copying, sharing, deleting and making private, with what each says. */
function useTrayActions(tray: UploadTray, format: LinkFormat) {
  const { toast } = useToast()
  const router = useRouter()
  const mounted = useMounted()
  const [copied, setCopied] = useState<ReadonlySet<number>>(new Set())

  const flash = (keys: readonly number[]) => {
    setCopied(new Set(keys))
    setTimeout(() => {
      if (mounted.current)
        setCopied((current) =>
          keys.every((key) => current.has(key)) ? new Set() : current
        )
    }, 2000)
  }

  const copy = async (rows: readonly TrayFile[], as: LinkFormat = format) => {
    const ready = rows.filter((row) => row.result)
    if (!ready.length) return
    if (await copyText(textFor(ready, as))) {
      flash(ready.length <= 50 ? ready.map((row) => row.key) : [])
      toast({
        title:
          ready.length === 1 ? 'Copied' : `${linksLabel(ready.length)} copied`,
      })
    } else
      toast({
        variant: 'destructive',
        title: 'Couldn’t copy',
        description: 'Open the file to copy its address.',
      })
  }

  const share = async (done: readonly TrayFile[]) => {
    const text = done.map((row) => row.result!.link).join('\n')
    try {
      await navigator.share(
        done.length === 1 ? { url: done[0]!.result!.link } : { text }
      )
    } catch {
      /* Closing the share sheet is not a failure. */
    }
  }

  const remove = async (file: TrayFile) => {
    const id = file.result?.id
    if (!id) return
    try {
      await apiRequest(`/api/files/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        fallback: 'The file could not be deleted.',
      })
      tray.remove(file.key)
      router.refresh()
      toast({ title: `Deleted ${textFileName(file)}` })
    } catch (failure) {
      toast({
        variant: 'destructive',
        title: 'Couldn’t delete the file',
        description:
          failure instanceof Error ? failure.message : 'Please try again.',
      })
    }
  }

  const makePrivate = async (rows: readonly TrayFile[]) => {
    const targets = rows.filter(
      (row) => row.result?.id && row.outcome?.visibility === 'PUBLIC'
    )
    let made = 0
    for (const row of targets) {
      try {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- one at a time, stopping at the first file that can't be changed
        await apiRequest(`/api/files/${encodeURIComponent(row.result!.id!)}`, {
          method: 'PATCH',
          body: { visibility: 'PRIVATE' },
          fallback: 'The file could not be made private.',
        })
        tray.amend(row.key, { visibility: 'PRIVATE' })
        made += 1
      } catch (failure) {
        toast({
          variant: 'destructive',
          title: `Couldn’t make ${textFileName(row)} private`,
          description:
            failure instanceof Error ? failure.message : 'Please try again.',
        })
        return
      }
    }
    if (made) {
      router.refresh()
      toast({
        title: made === 1 ? 'Made private' : `${filesLabel(made)} made private`,
        description: 'Only you can open them now.',
      })
    }
  }

  return { copied, flash, copy, share, remove, makePrivate }
}

/**
 * Copying with nothing selected (Ctrl/⌘+C, or Edit › Copy) copies the newest
 * batch's links. Returns what it last said, for screen readers.
 */
function useCopyShortcut(
  tray: UploadTray,
  format: LinkFormat,
  flash: (keys: readonly number[]) => void
) {
  const { toast } = useToast()
  const formatRef = useRef(format)
  const flashRef = useRef(flash)
  useEffect(() => {
    formatRef.current = format
    flashRef.current = flash
  })
  const [announcement, setAnnouncement] = useState('')
  useEffect(() => {
    const copying = (event: ClipboardEvent) => {
      if (!event.clipboardData || copyBelongsElsewhere(event)) return
      const state = tray.getState()
      const ready = state.files.filter(
        (file) => file.batch === state.batch && file.result
      )
      if (!ready.length) return
      event.preventDefault()
      event.clipboardData.setData(
        'text/plain',
        textFor(ready, formatRef.current)
      )
      if (ready.length <= 50) flashRef.current(ready.map((row) => row.key))
      const said =
        ready.length === 1
          ? 'Link copied'
          : `${linksLabel(ready.length)} copied`
      setAnnouncement(said)
      toast({ title: said })
    }
    document.addEventListener('copy', copying)
    return () => document.removeEventListener('copy', copying)
  }, [tray, toast])
  return announcement
}

/**
 * The Upload page. Files and entire folders go up the moment they land, with
 * parallel resumable transfers, pause/resume controls, and virtualized lists
 * for large batches.
 */
export function UploadForm({
  maxSize,
  saved,
  folder,
  tips: initialTips = null,
}: {
  /** Maximum file size in bytes, or null when unlimited. */
  maxSize: number | null
  saved: SavedUploadSettings
  /** The folder a link to Upload names, when it is the account's. */
  folder?: { id: string; name: string } | null
  /** The tips to show while nothing is listed, unless the account hid them. */
  tips?: UploadTipsShown | null
}) {
  const mounted = useMounted()
  const searchParams = useSearchParams()
  const requested = folderDestination(searchParams.get('folder'))
  const options = useUploadOptions(
    saved,
    requested
      ? {
          id: requested,
          name: folder?.id === requested ? folder.name : undefined,
        }
      : null
  )
  const {
    tray,
    files: trayFiles,
    batch,
    pause,
    speed: batchSpeed,
    batchRootFolder,
  } = useUploadTray()
  const [format, setFormat] = useLinkFormat()
  const [deleting, setDeleting] = useState<TrayFile | null>(null)
  const [tips, setTips] = useState(initialTips)
  const fileInput = useRef<HTMLInputElement>(null)
  const folderInput = useRef<HTMLInputElement>(null)
  const { toast } = useToast()
  const router = useRouter()

  const savedProfileId = saved.profile?.id ?? null
  const settings = useMemo(
    () => uploadSettings(options, savedProfileId),
    [options, savedProfileId]
  )

  const ingestion = useUploadIngestion({
    tray,
    maxSize,
    settings,
    canCreateFolders: options.can.chooseFolder,
    baseFolderId: options.effective.folderId,
    mounted,
  })

  useEffect(() => {
    const el = folderInput.current
    if (!el) return
    el.setAttribute('webkitdirectory', '')
    el.setAttribute('directory', '')
  }, [])

  // Files handed over by Paste, where they were pasted.
  const { setRefused } = ingestion
  useEffect(() => {
    const take = () => {
      const handed = takeHandoff('files')
      if (handed)
        setRefused(
          tray.add(handed.files, maxSize, {
            held: 'Check the settings above, then upload.',
          }).length
        )
    }
    take()
    return onHandoff(take)
  }, [tray, maxSize, setRefused])

  const dragging = useDropAnywhere(ingestion.handleDropSnapshot)
  usePasteAnywhere(ingestion.addFlatFiles)

  const summary = useMemo(
    () => batchSummary(trayFiles, batch, batchRootFolder),
    [trayFiles, batch, batchRootFolder]
  )
  const isPaused =
    pause.kind !== 'none' || (summary.pausedCount > 0 && !summary.going)
  useTabTitleProgress(summary.going, isPaused, summary.sent, summary.total)

  const actions = useTrayActions(tray, format)
  const announcement = useCopyShortcut(tray, format, actions.flash)

  const hideTips = async () => {
    const shown = tips
    setTips(null)
    try {
      await apiRequest('/api/profile/tips', {
        method: 'POST',
        body: { hide: 'upload' },
        fallback: 'Your choice could not be saved.',
      })
      router.refresh()
    } catch (failure) {
      if (!mounted.current) return
      setTips(shown)
      toast({
        variant: 'destructive',
        title: 'Couldn’t hide the tips',
        description:
          failure instanceof Error ? failure.message : 'Please try again.',
      })
    }
  }

  const empty = trayFiles.length === 0
  const chooseFiles = () => fileInput.current?.click()
  const chooseFolder = () => folderInput.current?.click()

  return (
    <div className="space-y-6">
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          ingestion.addFlatFiles(Array.from(event.target.files ?? []))
          event.target.value = ''
        }}
      />
      <input
        ref={folderInput}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          ingestion.addPickedFolder(event.target.files)
          event.target.value = ''
        }}
      />
      <div
        className={cn(
          'overflow-hidden rounded-lg border bg-panel transition-[border-color,box-shadow] motion-reduce:transition-none',
          dragging &&
            'border-primary shadow-[0_0_0_3px_hsl(var(--primary)/0.15)]'
        )}
      >
        {empty ? (
          <EmptyDropZone
            dragging={dragging}
            maxSize={maxSize}
            scanning={ingestion.scanning}
            onCancelScan={ingestion.cancelScan}
            onChooseFiles={chooseFiles}
            onChooseFolder={chooseFolder}
            tips={
              tips && <UploadTips shown={tips} onHide={() => void hideTips()} />
            }
          />
        ) : (
          <ChooseMore
            dragging={dragging}
            scanning={ingestion.scanning}
            onCancelScan={ingestion.cancelScan}
            onChooseFiles={chooseFiles}
            onChooseFolder={chooseFolder}
          />
        )}
        <div className="border-t border-border/60 bg-muted/20 p-2.5 sm:p-3">
          <UploadOptionsBar state={options} passwordId="upload-password" />
        </div>
      </div>

      {!empty && (
        <BatchSection
          summary={summary}
          tray={tray}
          pause={pause}
          speed={batchSpeed}
          settings={settings}
          format={format}
          onFormat={setFormat}
          announcement={announcement}
          canShareOption={options.can.share}
          actions={actions}
          onReleaseHeld={ingestion.releaseHeld}
          onRequestDelete={setDeleting}
        />
      )}
      <RefusedNote
        refused={ingestion.refused}
        unreadable={ingestion.unreadable}
        maxSize={maxSize}
      />
      <DeleteDialog
        file={deleting}
        onClose={() => setDeleting(null)}
        onDelete={(file) => void actions.remove(file)}
      />
    </div>
  )
}

function buildTrayItemProps({
  file,
  tray,
  format,
  actions,
  canDelete,
  canShareOption,
  onRequestDelete,
}: {
  file: TrayFile
  tray: UploadTray
  format: LinkFormat
  actions: ReturnType<typeof useTrayActions>
  canDelete: boolean
  canShareOption: boolean
  onRequestDelete: (file: TrayFile) => void
}): TrayItemProps {
  const canPrivate =
    canShareOption &&
    Boolean(file.result?.id) &&
    file.outcome?.visibility === 'PUBLIC'
  return {
    file,
    liveFile: tray.fileFor(file.key),
    format,
    copied: actions.copied.has(file.key),
    onCopy: (as: LinkFormat) => void actions.copy([file], as),
    onPause: () => tray.pause(file.key),
    onResume: () => tray.resume(file.key),
    onCancel: () => tray.cancel(file.key),
    onRetry: () => tray.retry(file.key),
    onRemove: () => tray.remove(file.key),
    onDelete:
      canDelete && file.result?.id ? () => onRequestDelete(file) : undefined,
    onMakePrivate: canPrivate
      ? () => void actions.makePrivate([file])
      : undefined,
  }
}

function platformHints(hydrated: boolean) {
  if (!hydrated) return { copyKey: 'Ctrl+C', canShare: false }
  return {
    copyKey: /Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘C' : 'Ctrl+C',
    canShare:
      typeof navigator.share === 'function' &&
      window.matchMedia('(pointer: coarse)').matches,
  }
}

/** The active batch section: heading, aggregate progress, filter/view bar, and cards/rows. */
function BatchSection({
  summary,
  tray,
  pause,
  speed,
  settings,
  format,
  onFormat,
  announcement,
  canShareOption,
  actions,
  onReleaseHeld,
  onRequestDelete,
}: {
  summary: BatchSummary
  tray: UploadTray
  pause: PauseState
  speed: number | null
  settings: IngestSettings
  format: LinkFormat
  onFormat: (next: LinkFormat) => void
  announcement: string
  canShareOption: boolean
  actions: ReturnType<typeof useTrayActions>
  onReleaseHeld: () => void
  onRequestDelete: (file: TrayFile) => void
}) {
  const hydrated = useHydrated()
  const { can } = usePermissions()
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [viewMode, setViewMode] = useState<ViewMode>('auto')
  const canDelete = can('files.delete')
  const { copyKey, canShare } = platformHints(hydrated)
  const viewState = deriveBatchViewState(summary, pause, statusFilter, viewMode)
  const visibleFiles = useMemo(
    () =>
      filterTrayFiles(
        summary.newest,
        viewState.activeFilter,
        viewState.pinActiveFirst
      ),
    [summary.newest, viewState.activeFilter, viewState.pinActiveFirst]
  )

  const rowProps = (file: TrayFile): TrayItemProps =>
    buildTrayItemProps({
      file,
      tray,
      format,
      actions,
      canDelete,
      canShareOption,
      onRequestDelete,
    })
  const tile = (file: TrayFile) => (
    <TrayTile key={file.key} {...rowProps(file)} />
  )

  return (
    <section aria-labelledby="upload-batch-heading" className="space-y-3">
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <BatchHeading
          summary={summary}
          pause={pause}
          speed={speed}
          announcement={announcement}
        />
        <BatchActions
          summary={summary}
          tray={tray}
          pause={pause}
          settings={settings}
          format={format}
          onFormat={onFormat}
          copyKey={copyKey}
          canShare={canShare}
          canMakePrivate={canShareOption}
          onReleaseHeld={onReleaseHeld}
          onCopy={() => void actions.copy(summary.done)}
          onShare={() => void actions.share(summary.done)}
          onMakePrivate={() => void actions.makePrivate(summary.publicDone)}
        />
      </div>

      {viewState.showBatchProgress && (
        <div className="space-y-1.5">
          <Progress
            value={viewState.percentDone}
            aria-label="Overall upload progress"
            className="h-1.5"
          />
          <p className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums text-muted-foreground">
            <span>
              {formatBytes(summary.sent)} / {formatBytes(summary.total)}
            </span>
            <span>{viewState.percentDone}%</span>
          </p>
        </div>
      )}

      {(viewState.showFilterStrip || viewState.showViewSwitch) && (
        <BatchToolbar
          summary={summary}
          showFilterStrip={viewState.showFilterStrip}
          showViewSwitch={viewState.showViewSwitch}
          filter={viewState.activeFilter}
          onFilter={setStatusFilter}
          view={viewState.effectiveView}
          onView={setViewMode}
        />
      )}

      {viewState.effectiveView === 'list' ? (
        <VirtualTrayList files={visibleFiles} rowProps={rowProps} />
      ) : (
        <ul className={tileGrid}>{visibleFiles.map(tile)}</ul>
      )}

      <EarlierFiles files={summary.earlier} tile={tile} rowProps={rowProps} />
    </section>
  )
}

/** A stack of prints, using the same ink as the page horizon. */
function UploadIllustration() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 128 80"
      className="w-full"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
    >
      <g transform="rotate(-16 50 44)">
        <rect
          x="22"
          y="13"
          width="48"
          height="56"
          rx="5"
          className="fill-panel"
        />
        <path d="M30 26h20M30 33h14M30 40h16" opacity=".7" />
      </g>
      <g transform="rotate(15 80 46)">
        <rect
          x="57"
          y="15"
          width="48"
          height="54"
          rx="5"
          className="fill-panel"
        />
        <circle cx="92" cy="29" r="4" fill="currentColor" />
        <path
          d="M62 50 83 36 99 53H62Z"
          fill="currentColor"
          fillOpacity=".25"
        />
      </g>
      <rect x="39" y="6" width="50" height="64" rx="6" fill="currentColor" />
      <path
        d="M64 50V26M54 36l10-10 10 10"
        className="stroke-primary-foreground"
        strokeWidth="3"
        strokeLinecap="round"
      />
      <path
        d="M12 12v8m-4-4h8m96 40v10m-5-5h10M99 2v7m-3.5-3.5h7"
        strokeLinecap="round"
      />
    </svg>
  )
}

/** Nothing listed yet: where to drop or choose files and folders, and the tips. */
function EmptyDropZone({
  dragging,
  maxSize,
  scanning,
  onCancelScan,
  onChooseFiles,
  onChooseFolder,
  tips,
}: {
  dragging: boolean
  maxSize: number | null
  scanning: { found: number } | null
  onCancelScan: () => void
  onChooseFiles: () => void
  onChooseFolder: () => void
  tips: ReactNode
}) {
  return (
    <div
      className={cn(
        'relative isolate flex flex-col items-center justify-center px-3 py-8 text-center transition-colors motion-reduce:transition-none sm:py-14',
        dragging && 'bg-primary/5'
      )}
    >
      <div
        aria-hidden="true"
        className="flare-drop pointer-events-none absolute inset-0 -z-10"
      />
      <span
        className={cn(
          'mb-4 grid h-20 w-32 place-items-center text-primary motion-safe:transition-transform',
          dragging && 'scale-110'
        )}
      >
        {scanning ? (
          <Loader2 className="h-8 w-8 animate-spin" aria-hidden="true" />
        ) : (
          <UploadIllustration />
        )}
      </span>
      <h2 className="flare-title text-balance text-2xl [@media(pointer:coarse)]:sr-only">
        {scanning
          ? `Scanning folder… ${scanning.found.toLocaleString()} found`
          : dragging
            ? 'Drop to upload'
            : 'Drop, paste or choose files and folders'}
      </h2>
      {scanning ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-4"
          onClick={onCancelScan}
        >
          Cancel scan
        </Button>
      ) : (
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2 [@media(pointer:coarse)]:mt-0">
          <Button type="button" onClick={onChooseFiles}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            Choose files
          </Button>
          <Button type="button" variant="outline" onClick={onChooseFolder}>
            <FolderPlus className="h-4 w-4" aria-hidden="true" />
            Choose folder
          </Button>
        </div>
      )}
      {maxSize !== null && (
        <p className="mt-3 text-xs text-muted-foreground">
          Up to {formatBytes(maxSize)} each
        </p>
      )}
      {tips}
    </div>
  )
}

/** Files are listed: a slimmer row to add more files or folders. */
function ChooseMore({
  dragging,
  scanning,
  onCancelScan,
  onChooseFiles,
  onChooseFolder,
}: {
  dragging: boolean
  scanning: { found: number } | null
  onCancelScan: () => void
  onChooseFiles: () => void
  onChooseFolder: () => void
}) {
  if (scanning) {
    return (
      <div className="flex min-h-14 items-center justify-between gap-2 px-3 text-sm sm:px-4">
        <span className="flex items-center gap-2 tabular-nums text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          Scanning folder… {scanning.found.toLocaleString()} found
        </span>
        <Button type="button" variant="ghost" size="sm" onClick={onCancelScan}>
          Cancel
        </Button>
      </div>
    )
  }
  return (
    <div
      className={cn(
        'flex min-h-14 items-center transition-colors motion-reduce:transition-none',
        dragging && 'bg-primary/5'
      )}
    >
      <button
        type="button"
        onClick={onChooseFiles}
        className={cn(
          'flex min-h-14 min-w-0 flex-1 items-center gap-2 px-3 text-left text-sm outline-none transition-colors hover:bg-muted/20 focus-visible:bg-muted/20 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none sm:px-4',
          dragging ? 'text-primary' : 'text-muted-foreground'
        )}
      >
        <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
        {dragging ? (
          <span className="font-medium">Drop to upload</span>
        ) : (
          <>
            <span className="truncate font-medium text-foreground">
              Choose more files
            </span>
            <span className="hidden truncate sm:inline [@media(pointer:coarse)]:hidden">
              or drop files and folders anywhere
            </span>
          </>
        )}
      </button>
      <div className="shrink-0 pr-2 sm:pr-3">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-8 gap-1.5 text-muted-foreground hover:text-foreground"
          onClick={onChooseFolder}
        >
          <FolderPlus className="h-4 w-4" aria-hidden="true" />
          <span className="max-sm:sr-only">Add folder</span>
        </Button>
      </div>
    </div>
  )
}

function BatchHeading({
  summary,
  pause,
  speed,
  announcement,
}: {
  summary: BatchSummary
  pause: PauseState
  speed: number | null
  announcement: string
}) {
  const { failed, going, held, done, newest } = summary
  const [status, detail] = batchStatus(summary, pause, speed)
  const paused = pause.kind !== 'none' || (summary.pausedCount > 0 && !going)
  return (
    <>
      <h2
        id="upload-batch-heading"
        className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-base font-semibold tracking-tight tabular-nums"
      >
        <span className="inline-flex items-center gap-1.5">
          {pause.kind === 'offline' && (
            <WifiOff
              className="h-4 w-4 text-muted-foreground"
              aria-hidden="true"
            />
          )}
          {status}
        </span>
        {detail && (
          <span
            className={cn(
              'text-xs font-normal tracking-normal',
              failed && !going && !held.length && !paused
                ? 'font-medium text-destructive'
                : 'text-muted-foreground'
            )}
          >
            <span className="sr-only">, </span>
            {detail}
          </span>
        )}
      </h2>
      <p className="sr-only" aria-live="polite">
        {done.length
          ? `${done.length} of ${filesLabel(newest.length)} uploaded`
          : ''}
      </p>
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
    </>
  )
}

/** What the batch can do: open its folder, pause/resume, retry failed, copy, clear. */
function BatchActions({
  summary,
  tray,
  pause,
  settings,
  format,
  onFormat,
  copyKey,
  canShare,
  canMakePrivate,
  onReleaseHeld,
  onCopy,
  onShare,
  onMakePrivate,
}: {
  summary: BatchSummary
  tray: UploadTray
  pause: PauseState
  settings: IngestSettings
  format: LinkFormat
  onFormat: (format: LinkFormat) => void
  copyKey: string
  canShare: boolean
  canMakePrivate: boolean
  onReleaseHeld: () => void
  onCopy: () => void
  onShare: () => void
  onMakePrivate: () => void
}) {
  const {
    batchFolder,
    done,
    held,
    newest,
    finished,
    going,
    pausedCount,
    retryableFailedCount,
    hasPending,
  } = summary
  const queuePaused = pause.kind !== 'none' || (pausedCount > 0 && !going)

  return (
    <div className="flex w-full flex-wrap items-center gap-1.5 sm:w-auto">
      {batchFolder && done.length > 0 && (
        <Button asChild variant="ghost" className="px-3">
          <Link href={libraryHref({ folder: batchFolder.id })}>
            <Folder className="h-4 w-4" aria-hidden="true" />
            Open {batchFolder.name}
          </Link>
        </Button>
      )}
      {going && pause.kind === 'none' && (
        <Button
          type="button"
          variant="outline"
          className="px-3"
          onClick={() => tray.pauseAll()}
        >
          <Pause className="h-4 w-4" aria-hidden="true" />
          Pause
        </Button>
      )}
      {queuePaused && (
        <Button
          type="button"
          variant="outline"
          className="px-3"
          onClick={() => tray.resumeAll()}
        >
          <Play className="h-4 w-4" aria-hidden="true" />
          Resume
        </Button>
      )}
      {retryableFailedCount > 0 && pause.kind !== 'error' && (
        <Button
          type="button"
          variant="outline"
          className="px-3"
          onClick={() => tray.retryFailed()}
        >
          <RotateCw className="h-4 w-4" aria-hidden="true" />
          {retryableFailedCount === 1
            ? 'Retry failed'
            : `Retry ${retryableFailedCount.toLocaleString()} failed`}
        </Button>
      )}
      {held.length > 0 ? (
        <Button
          className="px-3"
          disabled={'held' in settings}
          onClick={onReleaseHeld}
        >
          <Upload className="h-4 w-4" aria-hidden="true" />
          Upload {filesLabel(held.length)}
        </Button>
      ) : (
        done.length > 0 && (
          <div className="flex flex-1 items-center sm:flex-none">
            <Button
              className="flex-1 rounded-r-none px-3 focus-visible:z-10 sm:flex-none"
              onClick={onCopy}
            >
              <Copy className="h-4 w-4" aria-hidden="true" />
              {copyLabelFor(done.length, newest.length)}
              <kbd className="ml-0.5 hidden font-sans text-[11px] font-normal leading-4 opacity-60 [@media(pointer:fine)]:sm:inline">
                {copyKey}
              </kbd>
            </Button>
            <LinkFormatMenu format={format} onChange={onFormat} attached />
          </div>
        )
      )}
      {finished && (
        <Button
          variant="ghost"
          className="px-3 text-muted-foreground max-sm:hidden"
          onClick={() => tray.clear()}
          title="Uploaded files stay in your library"
        >
          Clear list
        </Button>
      )}
      <BatchMenu
        summary={summary}
        canShare={canShare}
        canMakePrivate={canMakePrivate}
        hasPending={hasPending}
        onShare={onShare}
        onMakePrivate={onMakePrivate}
        onCancelPending={() => tray.cancelPending()}
        onClear={() => tray.clear()}
      />
    </div>
  )
}

function BatchToolbar({
  summary,
  showFilterStrip,
  showViewSwitch,
  filter,
  onFilter,
  view,
  onView,
}: {
  summary: BatchSummary
  showFilterStrip: boolean
  showViewSwitch: boolean
  filter: StatusFilter
  onFilter: (next: StatusFilter) => void
  view: 'grid' | 'list'
  onView: (next: ViewMode) => void
}) {
  const activeCount = summary.sendingCount + summary.waiting
  const pills: { id: StatusFilter; label: string; count: number }[] = [
    { id: 'all', label: 'All', count: summary.newest.length },
    ...(activeCount > 0
      ? [{ id: 'active' as const, label: 'Active', count: activeCount }]
      : []),
    ...(summary.pausedCount > 0
      ? [{ id: 'paused' as const, label: 'Paused', count: summary.pausedCount }]
      : []),
    ...(summary.failedCount > 0
      ? [{ id: 'failed' as const, label: 'Failed', count: summary.failedCount }]
      : []),
    ...(summary.done.length > 0 && summary.done.length < summary.newest.length
      ? [{ id: 'done' as const, label: 'Done', count: summary.done.length }]
      : []),
  ]

  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      {showFilterStrip && pills.length > 1 ? (
        <div
          role="group"
          aria-label="Filter upload list"
          className="flex flex-wrap items-center gap-1"
        >
          {pills.map((pill) => {
            const selected = filter === pill.id
            return (
              <button
                key={pill.id}
                type="button"
                aria-pressed={selected}
                onClick={() => onFilter(pill.id)}
                className={cn(
                  'inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium tabular-nums outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none',
                  selected
                    ? 'border-primary/40 bg-primary/10 text-foreground'
                    : 'border-border/60 bg-transparent text-muted-foreground hover:bg-muted/40 hover:text-foreground',
                  pill.id === 'failed' && !selected && 'text-destructive'
                )}
              >
                {pill.label}
                <span className="opacity-70">
                  {pill.count.toLocaleString()}
                </span>
              </button>
            )
          })}
        </div>
      ) : (
        <span />
      )}
      {showViewSwitch && (
        <div
          role="group"
          aria-label="Upload list layout"
          className="inline-flex items-center rounded-lg border border-border/60 p-0.5"
        >
          <button
            type="button"
            aria-pressed={view === 'grid'}
            aria-label="Card grid"
            title="Card grid"
            onClick={() => onView('grid')}
            className={cn(
              'flex h-7 w-7 items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring',
              view === 'grid'
                ? 'bg-muted text-foreground'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-pressed={view === 'list'}
            aria-label="Compact list"
            title="Compact list"
            onClick={() => onView('list')}
            className={cn(
              'flex h-7 w-7 items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring',
              view === 'list'
                ? 'bg-muted text-foreground'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            <List className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  )
}

/** More for the batch; on phones Clear list moves in here, beside Copy. */
function BatchMenu({
  summary: { done, publicDone, finished },
  canShare,
  canMakePrivate,
  hasPending,
  onShare,
  onMakePrivate,
  onCancelPending,
  onClear,
}: {
  summary: BatchSummary
  canShare: boolean
  canMakePrivate: boolean
  hasPending: boolean
  onShare: () => void
  onMakePrivate: () => void
  onCancelPending: () => void
  onClear: () => void
}) {
  const sharing = canShare && done.length > 0
  const privatising = canMakePrivate && publicDone.length > 0
  const batchMenu = sharing || privatising || hasPending
  if (!batchMenu && !finished) return null
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className={cn(
            'h-9 w-9 data-[state=open]:bg-accent',
            !batchMenu && 'sm:hidden'
          )}
          aria-label="More for this list"
        >
          <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {sharing && (
          <DropdownMenuItem onSelect={onShare}>
            <Share2 className="h-4 w-4" aria-hidden="true" />
            Share…
          </DropdownMenuItem>
        )}
        {privatising && (
          <DropdownMenuItem onSelect={onMakePrivate}>
            <EyeOff className="h-4 w-4" aria-hidden="true" />
            {publicDone.length === 1
              ? 'Make private'
              : `Make ${publicDone.length.toLocaleString()} private`}
          </DropdownMenuItem>
        )}
        {hasPending && (
          <>
            {(sharing || privatising) && <DropdownMenuSeparator />}
            <DropdownMenuItem
              onSelect={onCancelPending}
              className="text-destructive focus:text-destructive"
            >
              <Ban className="h-4 w-4" aria-hidden="true" />
              Cancel remaining
            </DropdownMenuItem>
          </>
        )}
        {finished && (
          <DropdownMenuItem className="sm:hidden" onSelect={onClear}>
            <ListX className="h-4 w-4" aria-hidden="true" />
            Clear list
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function EarlierFiles({
  files: earlier,
  tile,
  rowProps,
}: {
  files: readonly TrayFile[]
  tile: (file: TrayFile) => ReactNode
  rowProps: (file: TrayFile) => TrayItemProps
}) {
  if (!earlier.length) return null
  return (
    <details className="group !mt-6 border-t border-border/60 pt-4">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-sm text-sm font-semibold outline-none hover:text-foreground/80 focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <ChevronRight
          className="h-4 w-4 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none"
          aria-hidden="true"
        />
        Earlier
        <span className="ml-1 text-xs font-normal tabular-nums text-muted-foreground">
          <span className="sr-only">, </span>
          {filesLabel(earlier.length)}
        </span>
      </summary>
      <div className="mt-3">
        {earlier.length >= VIRTUAL_LIST_THRESHOLD ? (
          <VirtualTrayList files={earlier} rowProps={rowProps} />
        ) : (
          <ul className={tileGrid}>{earlier.map(tile)}</ul>
        )}
      </div>
    </details>
  )
}

/** Files too large or unreadable to add, said once for the last selection. */
function RefusedNote({
  refused,
  unreadable,
  maxSize,
}: {
  refused: number
  unreadable: number
  maxSize: number | null
}) {
  if (refused <= 0 && unreadable <= 0) return null
  return (
    <div className="space-y-1.5">
      {refused > 0 && maxSize !== null && (
        <p
          role="alert"
          className="flex items-start gap-2 text-sm text-destructive"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {refused === 1
            ? `One file is larger than ${formatBytes(maxSize)} and wasn’t added.`
            : `${refused.toLocaleString()} files are larger than ${formatBytes(maxSize)} and weren’t added.`}
        </p>
      )}
      {unreadable > 0 && (
        <p
          role="alert"
          className="flex items-start gap-2 text-sm text-destructive"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {unreadable === 1
            ? 'One item in that folder couldn’t be read and was skipped.'
            : `${unreadable.toLocaleString()} items in that folder couldn’t be read and were skipped.`}
        </p>
      )}
    </div>
  )
}

function DeleteDialog({
  file,
  onClose,
  onDelete,
}: {
  file: TrayFile | null
  onClose: () => void
  onDelete: (file: TrayFile) => void
}) {
  return (
    <AlertDialog
      open={!!file}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Delete {file ? textFileName(file) : 'this file'}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            Its link stops working for everyone. This can’t be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            onClick={() => {
              if (file) onDelete(file)
            }}
          >
            Delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
