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
  type deriveBatchViewState,
  filesLabel,
  queueIsPaused,
} from './batch-summary'
import { LinkFormatMenu } from './link-format'
import type { useTrayActions } from './use-upload-form'

export type BatchActionProps = {
  summary: BatchSummary
  tray: UploadTray
  pause: PauseState
  settings: IngestSettings
  format: LinkFormat
  onFormat: (format: LinkFormat) => void
  canShareOption: boolean
  actions: ReturnType<typeof useTrayActions>
  onReleaseHeld: () => void
}

type PlatformHints = {
  copyKey: string
  canShare: boolean
}

export function BatchActions(props: BatchActionProps & PlatformHints) {
  const {
    summary,
    tray,
    pause,
    settings,
    format,
    onFormat,
    actions,
    onReleaseHeld,
    copyKey,
  } = props
  const {
    batchFolder,
    done,
    held,
    newest,
    finished,
    canPause,
    retryableFailedCount,
  } = summary
  const queuePaused = queueIsPaused(summary, pause)

  const control = (Icon: typeof Pause, label: string, onClick: () => void) => (
    <Button type="button" variant="outline" className="px-3" onClick={onClick}>
      <Icon className="h-4 w-4" />
      {label}
    </Button>
  )

  return (
    <div className="flex w-full flex-wrap items-center gap-1.5 sm:w-auto">
      {batchFolder && done.length > 0 && (
        <Button asChild variant="ghost" className="px-3">
          <Link href={libraryHref({ folder: batchFolder.id })}>
            <Folder className="h-4 w-4" />
            Open {batchFolder.name}
          </Link>
        </Button>
      )}
      {canPause &&
        pause.kind === 'none' &&
        control(Pause, 'Pause', () => tray.pauseAll())}
      {queuePaused && control(Play, 'Resume', () => tray.resumeAll())}
      {retryableFailedCount > 0 &&
        newest.length > 1 &&
        pause.kind !== 'error' &&
        control(
          RotateCw,
          retryableFailedCount === 1
            ? 'Retry failed'
            : `Retry ${retryableFailedCount.toLocaleString('en-US')} failed`,
          () => tray.retryFailed()
        )}
      {held.length > 0 ? (
        <Button
          className="px-3"
          disabled={'held' in settings}
          onClick={onReleaseHeld}
        >
          <Upload className="h-4 w-4" />
          Upload {filesLabel(held.length)}
        </Button>
      ) : (
        done.length > 0 && (
          <div className="flex flex-1 items-center sm:flex-none">
            <Button
              className="flex-1 rounded-r-none px-3 focus-visible:z-10 sm:flex-none"
              onClick={() => void actions.copy(done)}
            >
              <Copy className="h-4 w-4" />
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
      <BatchMenu {...props} />
    </div>
  )
}

const filters = [
  { id: 'all', label: 'All' },
  { id: 'active', label: 'Active' },
  { id: 'paused', label: 'Paused' },
  { id: 'failed', label: 'Failed' },
  { id: 'done', label: 'Done' },
] as const

const layouts = [
  { id: 'grid', label: 'Card grid', icon: LayoutGrid },
  { id: 'list', label: 'Compact list', icon: List },
] as const

export function BatchToolbar({
  state,
  onFilter,
  onView,
}: {
  state: ReturnType<typeof deriveBatchViewState>
  onFilter: (next: StatusFilter) => void
  onView: (next: ViewMode) => void
}) {
  const {
    counts,
    activeFilter,
    effectiveView,
    showFilterStrip,
    showViewSwitch,
  } = state
  const pills = filters.filter(
    ({ id }) =>
      id === 'all' ||
      (counts[id] > 0 && (id !== 'done' || counts.done < counts.all))
  )

  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      {showFilterStrip && pills.length > 1 ? (
        <div
          role="group"
          aria-label="Filter upload list"
          className="flex flex-wrap items-center gap-1"
        >
          {pills.map((pill) => {
            const selected = activeFilter === pill.id
            return (
              <button
                key={pill.id}
                type="button"
                aria-pressed={selected}
                onClick={() => onFilter(pill.id)}
                className={cn(
                  'inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium tabular-nums outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
                  selected
                    ? 'border-primary/40 bg-primary/10 text-foreground'
                    : 'border-border/60 bg-transparent text-muted-foreground hover:bg-muted/40 hover:text-foreground',
                  pill.id === 'failed' && !selected && 'text-destructive'
                )}
              >
                {pill.label}
                <span>{counts[pill.id].toLocaleString('en-US')}</span>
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
          {layouts.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              aria-pressed={effectiveView === id}
              aria-label={label}
              title={label}
              onClick={() => onView(id)}
              className={cn(
                'flex h-7 w-7 items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring',
                effectiveView === id
                  ? 'bg-muted text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              <Icon className="h-3.5 w-3.5" />
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** More for the batch; on phones Clear list moves in here, beside Copy. */
function BatchMenu({
  summary: { done, publicDone, finished, hasPending },
  tray,
  actions,
  canShareOption: canMakePrivate,
  canShare,
}: BatchActionProps & PlatformHints) {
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
          <MoreHorizontal className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {sharing && (
          <DropdownMenuItem onSelect={() => void actions.share(done)}>
            <Share2 className="h-4 w-4" />
            Share…
          </DropdownMenuItem>
        )}
        {privatising && (
          <DropdownMenuItem
            onSelect={() => void actions.makePrivate(publicDone)}
          >
            <EyeOff className="h-4 w-4" />
            {publicDone.length === 1
              ? 'Make private'
              : `Make ${publicDone.length.toLocaleString('en-US')} private`}
          </DropdownMenuItem>
        )}
        {hasPending && (
          <>
            {(sharing || privatising) && <DropdownMenuSeparator />}
            <DropdownMenuItem
              onSelect={() => tray.cancelPending()}
              className="text-destructive focus:text-destructive"
            >
              <Ban className="h-4 w-4" />
              Cancel remaining
            </DropdownMenuItem>
          </>
        )}
        {finished && (
          <DropdownMenuItem className="sm:hidden" onSelect={() => tray.clear()}>
            <ListX className="h-4 w-4" />
            Clear list
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
