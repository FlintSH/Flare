'use client'

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'

import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Folder,
  Loader2,
  Pause,
  Play,
  RotateCw,
  WifiOff,
  X,
} from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'

import { copyText } from '@/lib/client/clipboard'
import { libraryHref } from '@/lib/library/contract'
import { allows } from '@/lib/permissions/actions'
import Link from '@/lib/router/link'
import { usePathname } from '@/lib/router/navigation'
import {
  type FolderScanActivity,
  folderScanActivity,
  setUploadDockMounted,
} from '@/lib/uploads/activity'
import { type LinkFormat, formatLink } from '@/lib/uploads/link-formats'
import type { PauseState, TrayFile, UploadTray } from '@/lib/uploads/tray'
import { cn } from '@/lib/utils'

import { usePermissions } from '@/hooks/use-permissions'
import { useToast } from '@/hooks/use-toast'
import { useUploadTray } from '@/hooks/use-upload-tray'

import { type BatchSummary, linksLabel, queueIsPaused } from './batch-summary'
import {
  type DockFilter,
  type DockHeading,
  canCopyCollapsed,
  dockHeading,
  dockProgressDetail,
  dockRows,
  dockSummary,
  isDockVisible,
} from './dock-state'
import { useLinkFormat } from './link-format'
import { type DockRowCallbacks, UploadDockList } from './upload-dock-rows'

const UPLOAD_PATH = '/dashboard/upload'

function useIsNarrowViewport() {
  const [narrow, setNarrow] = useState(false)
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const query = window.matchMedia('(max-width: 639px)')
    const sync = () => setNarrow(query.matches)
    sync()
    query.addEventListener('change', sync)
    return () => query.removeEventListener('change', sync)
  }, [])
  return narrow
}

function useDockOffset(
  ref: React.RefObject<HTMLElement | null>,
  visible: boolean
) {
  useEffect(() => {
    const root = document.documentElement
    if (!visible || !ref.current) {
      root.style.removeProperty('--upload-dock-offset')
      return
    }
    const el = ref.current
    const update = () => {
      const height = Math.ceil(el.getBoundingClientRect().height)
      root.style.setProperty('--upload-dock-offset', `${height + 16}px`)
    }
    update()
    if (typeof ResizeObserver === 'undefined') {
      return () => root.style.removeProperty('--upload-dock-offset')
    }
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => {
      observer.disconnect()
      root.style.removeProperty('--upload-dock-offset')
    }
  }, [ref, visible])
}

function useDockClipboard(
  format: LinkFormat,
  done: readonly TrayFile[],
  toast: ReturnType<typeof useToast>['toast']
) {
  const [copiedKeys, setCopiedKeys] = useState<ReadonlySet<number>>(new Set())
  const [copiedRows, setCopiedRows] = useState<readonly TrayFile[] | null>(null)
  const copyTimers = useRef<
    Map<number | 'batch', ReturnType<typeof setTimeout>>
  >(new Map())

  useEffect(() => {
    const timers = copyTimers.current
    return () => {
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
    }
  }, [])

  const copyFile = useCallback(
    async (file: TrayFile) => {
      if (!file.result) return
      const text = formatLink(format, {
        link: file.result.link,
        name: file.result.name,
        type: file.type,
      })
      if (await copyText(text)) {
        setCopiedKeys((prev) => new Set(prev).add(file.key))
        const existing = copyTimers.current.get(file.key)
        if (existing) clearTimeout(existing)
        const timer = setTimeout(() => {
          copyTimers.current.delete(file.key)
          setCopiedKeys((prev) => {
            const next = new Set(prev)
            next.delete(file.key)
            return next
          })
        }, 1600)
        copyTimers.current.set(file.key, timer)
      } else {
        toast({
          variant: 'destructive',
          title: 'Couldn’t copy the link',
          description: 'Open the file to copy its address.',
        })
      }
    },
    [format, toast]
  )

  const copyAll = useCallback(async () => {
    if (!done.length) return
    const text = done
      .map((item) =>
        formatLink(format, {
          link: item.result!.link,
          name: item.result!.name,
          type: item.type,
        })
      )
      .join('\n')
    if (await copyText(text)) {
      setCopiedRows(done)
      const existing = copyTimers.current.get('batch')
      if (existing) clearTimeout(existing)
      const timer = setTimeout(() => {
        copyTimers.current.delete('batch')
        setCopiedRows(null)
      }, 1600)
      copyTimers.current.set('batch', timer)
    } else {
      toast({
        variant: 'destructive',
        title:
          done.length === 1
            ? 'Couldn’t copy the link'
            : 'Couldn’t copy the links',
        description: 'Open Upload or Files to copy addresses.',
      })
    }
  }, [done, format, toast])

  return { copiedKeys, copiedBatch: copiedRows === done, copyFile, copyAll }
}

/**
 * Compact Google Drive-style corner upload manager shown across all dashboard
 * pages outside `/dashboard/upload`. Supports collapse/expand, per-file and
 * batch pause/resume/cancel/retry, one-click link copying, and virtualized
 * scrolling for 1,000+ file folder drops.
 */
export function UploadDock() {
  const pathname = usePathname()
  const { user } = usePermissions()
  const { toast } = useToast()
  const [format] = useLinkFormat()
  const {
    tray,
    files: trayFiles,
    batch,
    activityId,
    pause,
    speed,
    batchRootFolder,
  } = useUploadTray()
  const scan = useSyncExternalStore(
    folderScanActivity.subscribe,
    folderScanActivity.get,
    folderScanActivity.get
  )

  const summary = useMemo(
    () => dockSummary(trayFiles, batch, batchRootFolder),
    [trayFiles, batch, batchRootFolder]
  )
  const onUploadPage = pathname === UPLOAD_PATH

  const [dismissedActivity, setDismissedActivity] = useState(0)
  const [userCollapsed, setUserCollapsed] = useState<boolean | null>(null)
  const [filterState, setFilterState] = useState<{
    mode: DockFilter
    activity: number
  }>({ mode: 'all', activity: 0 })
  // The uploads and folder scan the open cancel question is about.
  const [confirming, setConfirming] = useState<{
    activityId: number
    cancelScan: (() => void) | null
  } | null>(null)

  const narrow = useIsNarrowViewport()
  const dockRef = useRef<HTMLElement>(null)
  const { copiedKeys, copiedBatch, copyFile, copyAll } = useDockClipboard(
    format,
    summary.done,
    toast
  )

  const visible = isDockVisible(
    onUploadPage,
    summary.newest.length,
    activityId,
    dismissedActivity,
    scan
  )
  const collapsed = userCollapsed ?? narrow
  const filter: DockFilter =
    filterState.activity === activityId ? filterState.mode : 'all'
  const cancelScan = scan?.cancel ?? null
  const unfinished = scan !== null || summary.hasPending
  const showingConfirm =
    unfinished &&
    confirming?.activityId === activityId &&
    confirming.cancelScan === cancelScan

  useEffect(() => {
    setUploadDockMounted(!onUploadPage)
    return () => setUploadDockMounted(false)
  }, [onUploadPage])

  useDockOffset(dockRef, visible)

  const canViewFiles = allows(user, 'viewFiles')
  const heading = useMemo(
    () => dockHeading(summary, pause, scan),
    [summary, pause, scan]
  )
  const progress = useMemo(
    () => dockProgressDetail(summary, speed),
    [summary, speed]
  )
  const rows = useMemo(() => dockRows(summary, filter), [summary, filter])

  if (!visible) return null

  const queuePaused = queueIsPaused(summary, pause)
  const showProgressBar =
    !scan && (summary.going || queuePaused) && summary.total > 0

  const resetDismiss = () => {
    setUserCollapsed(null)
    setFilterState({ mode: 'all', activity: activityId })
    setDismissedActivity(activityId)
  }

  const handleClose = () => {
    if (!unfinished) {
      setConfirming(null)
      resetDismiss()
      return
    }
    setUserCollapsed(false)
    setConfirming({ activityId, cancelScan })
  }

  const handleConfirmCancel = () => {
    const wasScanning = Boolean(scan)
    const hadPending = summary.hasPending
    scan?.cancel()
    if (hadPending) tray.cancelPending()
    setConfirming(null)
    if (
      !summary.finishingCount &&
      summary.done.length === 0 &&
      (hadPending || !wasScanning)
    ) {
      resetDismiss()
    }
  }

  const callbacks: DockRowCallbacks = {
    format,
    copiedKeys,
    canViewFiles,
    onCopyFile: (file) => void copyFile(file),
    onPause: (key) => tray.pause(key),
    onResume: (key) => tray.resume(key),
    onCancel: (key) => tray.cancel(key),
    onRetry: (key) => tray.retry(key),
    onRemove: (key) => tray.remove(key),
  }

  return (
    <section
      ref={dockRef}
      aria-label="Uploads"
      className="fixed inset-x-3 bottom-3 z-40 overflow-hidden rounded-xl border border-border/80 bg-overlay/95 text-popover-foreground shadow-xl shadow-black/20 backdrop-blur-xl dark:shadow-black/60 sm:inset-x-auto sm:bottom-4 sm:right-4 sm:w-[388px]"
    >
      <DockHeader
        heading={heading}
        summary={summary}
        pause={pause}
        scan={scan}
        collapsed={collapsed}
        showCollapsedRail={collapsed && showProgressBar}
        percent={progress.percent}
        queuePaused={queuePaused}
        copiedBatch={copiedBatch}
        onCopyAll={copyAll}
        onPauseAll={() => tray.pauseAll()}
        onResumeAll={() => tray.resumeAll()}
        onToggleCollapse={() => setUserCollapsed(!collapsed)}
        onClose={handleClose}
      />

      {showingConfirm && (
        <DockCancelConfirm
          scanning={Boolean(scan)}
          hasPending={summary.hasPending}
          onKeep={() => setConfirming(null)}
          onCancelAll={handleConfirmCancel}
        />
      )}

      {!collapsed && (
        <DockBody
          summary={summary}
          scan={scan}
          pause={pause}
          progress={progress}
          showProgressBar={showProgressBar}
          filter={filter}
          rows={rows}
          tray={tray}
          callbacks={callbacks}
          canViewFiles={canViewFiles}
          copiedBatch={copiedBatch}
          onFilterChange={(mode) =>
            setFilterState({ mode, activity: activityId })
          }
          onCancelScan={() => scan?.cancel()}
          onRetryFailed={() => tray.retryFailed()}
          onCopyAll={copyAll}
        />
      )}

      <p className="sr-only" aria-live="polite">
        {heading.title}
        {heading.detail ? `, ${heading.detail}` : ''}
      </p>
    </section>
  )
}

function DockBody({
  summary,
  scan,
  pause,
  progress,
  showProgressBar,
  filter,
  rows,
  tray,
  callbacks,
  canViewFiles,
  copiedBatch,
  onFilterChange,
  onCancelScan,
  onRetryFailed,
  onCopyAll,
}: {
  summary: BatchSummary
  scan: FolderScanActivity
  pause: PauseState
  progress: { readonly percent: number; readonly metrics: string }
  showProgressBar: boolean
  filter: DockFilter
  rows: readonly TrayFile[]
  tray: UploadTray
  callbacks: DockRowCallbacks
  canViewFiles: boolean
  copiedBatch: boolean
  onFilterChange: (mode: DockFilter) => void
  onCancelScan: () => void
  onRetryFailed: () => void
  onCopyAll: () => void
}) {
  const showFilter =
    !scan &&
    summary.failedCount > 0 &&
    summary.newest.length > summary.failedCount

  return (
    <>
      {showProgressBar && (
        <div className="border-t border-border/50 px-3 py-2">
          <Progress
            value={progress.percent}
            aria-label="Overall upload progress"
            className="h-1"
          />
          <p className="mt-1.5 flex items-center justify-between gap-2 text-xs tabular-nums text-muted-foreground">
            <span className="text-pretty">{progress.metrics}</span>
            <span className="shrink-0">{progress.percent}%</span>
          </p>
        </div>
      )}

      {showFilter && (
        <div className="flex items-center gap-1 border-t border-border/50 px-3 py-1.5">
          <FilterChip
            active={filter === 'all'}
            onClick={() => onFilterChange('all')}
          >
            All {summary.newest.length.toLocaleString('en-US')}
          </FilterChip>
          <FilterChip
            active={filter === 'failed'}
            destructive
            onClick={() => onFilterChange('failed')}
          >
            Failed {summary.failedCount.toLocaleString('en-US')}
          </FilterChip>
        </div>
      )}

      {!scan && (
        <div className="border-t border-border/50">
          <UploadDockList files={rows} tray={tray} callbacks={callbacks} />
        </div>
      )}

      <DockFooter
        summary={summary}
        scan={scan}
        pause={pause}
        canViewFiles={canViewFiles}
        copiedBatch={copiedBatch}
        onCancelScan={onCancelScan}
        onRetryFailed={onRetryFailed}
        onCopyAll={onCopyAll}
      />
    </>
  )
}

function DockStatusGlyph({ icon }: { icon: DockHeading['icon'] }) {
  switch (icon) {
    case 'scan':
    case 'uploading':
      return (
        <Loader2
          className="h-4 w-4 shrink-0 animate-spin text-primary"
          aria-hidden="true"
        />
      )
    case 'paused':
      return (
        <Pause
          className="h-4 w-4 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
      )
    case 'offline':
      return (
        <WifiOff
          className="h-4 w-4 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
      )
    case 'failed':
      return (
        <AlertTriangle
          className="h-4 w-4 shrink-0 text-destructive"
          aria-hidden="true"
        />
      )
    case 'done':
      return (
        <CheckCircle2
          className="h-4 w-4 shrink-0 text-success"
          aria-hidden="true"
        />
      )
  }
}

function DockDisclosure({
  heading,
  collapsed,
  completeCount,
  onToggle,
}: {
  heading: DockHeading
  collapsed: boolean
  completeCount: number
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={!collapsed}
      aria-label={collapsed ? 'Expand uploads' : 'Minimize uploads'}
      className="flex min-w-0 flex-1 items-center gap-2 max-sm:min-h-11 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-md"
    >
      <DockStatusGlyph icon={heading.icon} />
      <span className="min-w-0 flex-1 text-sm font-semibold tracking-tight tabular-nums text-balance">
        {completeCount
          ? `${completeCount.toLocaleString('en-US')} uploaded`
          : heading.title}
      </span>
      {!completeCount && heading.detail && (
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
          {heading.detail}
        </span>
      )}
      {collapsed ? (
        <ChevronUp
          className="size-4 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
      ) : (
        <ChevronDown
          className="size-4 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
      )}
    </button>
  )
}

function DockHeader({
  heading,
  summary,
  pause,
  scan,
  collapsed,
  showCollapsedRail,
  percent,
  queuePaused,
  copiedBatch,
  onCopyAll,
  onPauseAll,
  onResumeAll,
  onToggleCollapse,
  onClose,
}: {
  heading: DockHeading
  summary: BatchSummary
  pause: PauseState
  scan: FolderScanActivity
  collapsed: boolean
  showCollapsedRail: boolean
  percent: number
  queuePaused: boolean
  copiedBatch: boolean
  onCopyAll: () => void
  onPauseAll: () => void
  onResumeAll: () => void
  onToggleCollapse: () => void
  onClose: () => void
}) {
  const quickCopy = collapsed && canCopyCollapsed(summary, heading)
  const showPause = !scan && summary.canPause && pause.kind === 'none'
  const showResume = !scan && queuePaused && pause.kind !== 'offline'

  return (
    <div className="relative flex items-center justify-between gap-2 bg-muted/40 px-3 py-1 sm:py-2.5">
      <DockDisclosure
        heading={heading}
        collapsed={collapsed}
        completeCount={quickCopy ? summary.done.length : 0}
        onToggle={onToggleCollapse}
      />

      <div className="flex shrink-0 items-center gap-0.5">
        {quickCopy && (
          <Button
            type="button"
            size="sm"
            className="w-20 px-1 max-sm:h-11"
            aria-live="polite"
            onClick={onCopyAll}
          >
            {copiedBatch
              ? 'Copied'
              : summary.done.length === 1
                ? 'Copy link'
                : 'Copy links'}
          </Button>
        )}
        {showPause && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-7 w-7 text-muted-foreground hover:text-foreground max-sm:size-11"
            aria-label="Pause all uploads"
            title="Pause all"
            onClick={onPauseAll}
          >
            <Pause className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        )}
        {showResume && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-7 w-7 text-muted-foreground hover:text-foreground max-sm:size-11"
            aria-label="Resume all uploads"
            title="Resume all"
            onClick={onResumeAll}
          >
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-7 w-7 text-muted-foreground hover:text-foreground max-sm:size-11"
          aria-label="Close uploads panel"
          title="Close"
          onClick={onClose}
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>

      {showCollapsedRail && (
        <span
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute bottom-0 left-0 h-0.5 transition-[width] duration-200 ease-out motion-reduce:transition-none',
            queuePaused ? 'bg-muted-foreground/50' : 'bg-primary'
          )}
          style={{ width: `${percent}%` }}
        />
      )}
    </div>
  )
}

function DockCancelConfirm({
  scanning,
  hasPending,
  onKeep,
  onCancelAll,
}: {
  scanning: boolean
  hasPending: boolean
  onKeep: () => void
  onCancelAll: () => void
}) {
  const prompt =
    scanning && hasPending
      ? 'Stop scan and cancel uploads?'
      : scanning
        ? 'Stop scanning this folder?'
        : 'Cancel remaining uploads?'
  const confirmLabel = scanning && !hasPending ? 'Stop scan' : 'Cancel all'

  return (
    <div className="flex items-center justify-between gap-2 border-t border-border/60 bg-destructive/10 px-3 py-2 text-xs">
      <span className="font-medium text-foreground">{prompt}</span>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs"
          onClick={onKeep}
        >
          Keep going
        </Button>
        <Button
          type="button"
          variant="destructive"
          size="sm"
          className="h-7 px-2 text-xs"
          onClick={onCancelAll}
        >
          {confirmLabel}
        </Button>
      </div>
    </div>
  )
}

function FilterChip({
  active,
  destructive,
  onClick,
  children,
}: {
  active: boolean
  destructive?: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'inline-flex h-6 items-center rounded-full border px-2 text-xs font-medium tabular-nums outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
        active
          ? 'border-primary/40 bg-primary/10 text-foreground'
          : 'border-border/60 text-muted-foreground hover:bg-muted/40 hover:text-foreground',
        destructive && !active && 'text-destructive'
      )}
    >
      {children}
    </button>
  )
}

function DockFooter({
  summary,
  scan,
  pause,
  canViewFiles,
  copiedBatch,
  onCancelScan,
  onRetryFailed,
  onCopyAll,
}: {
  summary: BatchSummary
  scan: FolderScanActivity
  pause: PauseState
  canViewFiles: boolean
  copiedBatch: boolean
  onCancelScan: () => void
  onRetryFailed: () => void
  onCopyAll: () => void
}) {
  if (scan) {
    return (
      <div className="flex items-center justify-end border-t border-border/50 bg-muted/20 px-3 py-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs"
          onClick={onCancelScan}
        >
          Cancel scan
        </Button>
      </div>
    )
  }

  const copyLabel =
    summary.done.length === 1
      ? 'Copy link'
      : `Copy ${linksLabel(summary.done.length)}`

  return (
    <div className="flex items-center justify-between gap-2 border-t border-border/50 bg-muted/20 px-3 py-2">
      <div className="min-w-0">
        {canViewFiles && summary.batchFolder && summary.done.length > 0 ? (
          <Link
            href={libraryHref({ folder: summary.batchFolder.id })}
            className="inline-flex max-w-[175px] items-center gap-1.5 rounded px-1.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
          >
            <Folder className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">Open {summary.batchFolder.name}</span>
          </Link>
        ) : (
          <Link
            href={UPLOAD_PATH}
            className="inline-flex items-center rounded px-1.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
          >
            Open Upload
          </Link>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {summary.retryableFailedCount > 0 &&
          summary.newest.length > 1 &&
          pause.kind !== 'error' && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={onRetryFailed}
            >
              <RotateCw className="h-3 w-3" aria-hidden="true" />
              Retry
            </Button>
          )}
        {summary.done.length > 0 && (
          <Button
            type="button"
            size="sm"
            className="h-7 px-2.5 text-xs"
            onClick={onCopyAll}
          >
            {copiedBatch ? (
              <>
                <Check className="h-3 w-3" aria-hidden="true" />
                Copied
              </>
            ) : (
              <>
                <Copy className="h-3 w-3" aria-hidden="true" />
                {copyLabel}
              </>
            )}
          </Button>
        )}
      </div>
    </div>
  )
}
