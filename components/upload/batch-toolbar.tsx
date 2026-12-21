'use client'

import {
  Ban,
  Copy,
  EyeOff,
  Folder,
  LayoutGrid,
  List,
  ListX,
  MoreHorizontal,
  Pause,
  Play,
  RotateCw,
  Share2,
  Upload,
} from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

import { libraryHref } from '@/lib/library/contract'
import Link from '@/lib/router/link'
import type { IngestSettings } from '@/lib/uploads/ingest'
import { type LinkFormat } from '@/lib/uploads/link-formats'
import type { PauseState, UploadTray } from '@/lib/uploads/tray'
import { cn } from '@/lib/utils'

import {
  type BatchSummary,
  type StatusFilter,
  type ViewMode,
  copyLabelFor,
  filesLabel,
  queueIsPaused,
} from './batch-summary'
import { LinkFormatMenu } from './link-format'

/** What the batch can do: open its folder, pause/resume, retry failed, copy, clear. */
export function BatchActions({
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
    canPause,
    retryableFailedCount,
    hasPending,
  } = summary
  const queuePaused = queueIsPaused(summary, pause)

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
      {canPause && pause.kind === 'none' && (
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
      {retryableFailedCount > 0 &&
        summary.newest.length > 1 &&
        pause.kind !== 'error' && (
          <Button
            type="button"
            variant="outline"
            className="px-3"
            onClick={() => tray.retryFailed()}
          >
            <RotateCw className="h-4 w-4" aria-hidden="true" />
            {retryableFailedCount === 1
              ? 'Retry failed'
              : `Retry ${retryableFailedCount.toLocaleString('en-US')} failed`}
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
              <kbd className="opacity-80 ml-0.5 hidden font-sans text-xs font-normal [@media(pointer:fine)]:sm:inline">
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

export function BatchToolbar({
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
                <span>{pill.count.toLocaleString('en-US')}</span>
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
              : `Make ${publicDone.length.toLocaleString('en-US')} private`}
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
