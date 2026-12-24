'use client'

import { type ReactNode, useMemo, useState } from 'react'

import {
  AlertCircle,
  ChevronRight,
  FolderPlus,
  Loader2,
  Plus,
  Upload,
  WifiOff,
} from 'lucide-react'

import { destructiveActionClassName } from '@/components/shared/form-styles'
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
import { Progress } from '@/components/ui/progress'

import type { IngestSettings } from '@/lib/uploads/ingest'
import { type LinkFormat } from '@/lib/uploads/link-formats'
import type { PauseState, TrayFile, UploadTray } from '@/lib/uploads/tray'
import { cn, formatBytes } from '@/lib/utils'

import { useHydrated } from '@/hooks/use-hydrated'
import { usePermissions } from '@/hooks/use-permissions'

import {
  type BatchSummary,
  type StatusFilter,
  VIRTUAL_LIST_THRESHOLD,
  type ViewMode,
  batchStatus,
  deriveBatchViewState,
  filesLabel,
  filterTrayFiles,
  queueIsPaused,
} from './batch-summary'
import { BatchActions, BatchToolbar } from './batch-toolbar'
import { type TrayItemProps, TrayTile } from './tray-tile'
import { textFileName, useTrayActions } from './use-upload-form'
import { VirtualTrayList } from './virtual-tray-list'

/** The library's card grid, a little denser. */
const tileGrid = 'grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4'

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
export function BatchSection({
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

/** Nothing listed yet: where to drop or choose files and folders, and the tips. */
export function EmptyDropZone({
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
        'flex flex-col items-center justify-center px-4 py-12 text-center transition-colors motion-reduce:transition-none sm:py-16',
        dragging && 'bg-primary/5'
      )}
    >
      <span
        className={cn(
          'mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-muted text-muted-foreground transition-transform motion-reduce:transition-none',
          dragging && 'scale-110 bg-primary text-primary-foreground'
        )}
      >
        {scanning ? (
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
        ) : (
          <Upload className="h-5 w-5" aria-hidden="true" />
        )}
      </span>
      <h2 className="text-balance text-lg font-semibold tracking-tight [@media(pointer:coarse)]:sr-only">
        {scanning
          ? `Scanning folder… ${scanning.found.toLocaleString('en-US')} found`
          : dragging
            ? 'Drop to upload'
            : 'Drop files or folders, or paste files'}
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
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2 [@media(pointer:coarse)]:mt-0">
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
        <p className="mt-2 text-xs text-muted-foreground">
          Up to {formatBytes(maxSize)} per file
        </p>
      )}
      {tips}
    </div>
  )
}

/** Files are listed: a slimmer row to add more files or folders. */
export function ChooseMore({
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
          Scanning folder… {scanning.found.toLocaleString('en-US')} found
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
              or drop files and folders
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
  const paused = queueIsPaused(summary, pause)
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
export function RefusedNote({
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
            ? `Skipped one file over ${formatBytes(maxSize)}.`
            : `Skipped ${refused.toLocaleString('en-US')} files over ${formatBytes(maxSize)}.`}
        </p>
      )}
      {unreadable > 0 && (
        <p
          role="alert"
          className="flex items-start gap-2 text-sm text-destructive"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {unreadable === 1
            ? 'Skipped one unreadable item in that folder.'
            : `Skipped ${unreadable.toLocaleString('en-US')} unreadable items in that folder.`}
        </p>
      )}
    </div>
  )
}

export function DeleteDialog({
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
            className={destructiveActionClassName}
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
