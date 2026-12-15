import type { FolderScanActivity } from '@/lib/uploads/activity'
import { formatSpeed } from '@/lib/uploads/speed'
import type { PauseState, TrayFile } from '@/lib/uploads/tray'
import { formatBytes } from '@/lib/utils'

import {
  type BatchSummary,
  batchSummary,
  filterTrayFiles,
  queueIsPaused,
} from './batch-summary'

export type DockFilter = 'all' | 'failed'

export type DockStatusIcon =
  'scan' | 'uploading' | 'paused' | 'offline' | 'done' | 'failed'

export interface DockHeading {
  readonly icon: DockStatusIcon
  readonly title: string
  readonly detail: string | null
}

/** The collapsed bar cannot explain partial results. Only copy a full batch. */
export function canCopyCollapsed(summary: BatchSummary, heading: DockHeading) {
  return (
    heading.icon === 'done' &&
    summary.done.length > 0 &&
    summary.done.length === summary.newest.length
  )
}

function etaLabel(seconds: number): string | null {
  if (!Number.isFinite(seconds) || seconds <= 0) return null
  if (seconds < 60) return `about ${Math.max(1, Math.round(seconds))} s left`
  if (seconds < 3600) return `about ${Math.round(seconds / 60)} min left`
  return `about ${Math.round(seconds / 360) / 10} h left`
}

/** Concise Google Drive-style header copy for the corner upload dock. */
export function dockHeading(
  summary: BatchSummary,
  pause: PauseState,
  scan: FolderScanActivity
): DockHeading {
  if (scan) {
    return {
      icon: 'scan',
      title: 'Scanning folder…',
      detail: `${scan.found.toLocaleString('en-US')} found`,
    }
  }

  const totalCount = summary.newest.length
  const doneCount = summary.done.length
  const failedCount = summary.failedCount
  const remainingCount = summary.waiting + summary.pausedCount

  if (summary.singleFailure && !queueIsPaused(summary, pause))
    return { icon: 'failed', title: 'Upload failed', detail: null }
  if (summary.retrying && pause.kind === 'none')
    return { icon: 'uploading', title: 'Retrying…', detail: null }
  if (pause.kind === 'offline') {
    return {
      icon: 'offline',
      title: 'Offline · waiting',
      detail: remainingCount
        ? `${remainingCount.toLocaleString('en-US')} left`
        : null,
    }
  }

  if (pause.kind === 'user' || (summary.pausedCount > 0 && !summary.going)) {
    return {
      icon: 'paused',
      title: 'Uploads paused',
      detail:
        doneCount > 0
          ? `${doneCount.toLocaleString('en-US')} of ${totalCount.toLocaleString('en-US')}`
          : remainingCount > 0
            ? `${remainingCount.toLocaleString('en-US')} left`
            : null,
    }
  }

  if (pause.kind === 'error') {
    return {
      icon: 'failed',
      title: 'Uploads paused',
      detail: remainingCount
        ? `${remainingCount.toLocaleString('en-US')} waiting`
        : `${failedCount.toLocaleString('en-US')} failed`,
    }
  }

  if (summary.going) {
    const current = Math.min(doneCount + failedCount + 1, totalCount)
    return {
      icon: 'uploading',
      title:
        totalCount === 1
          ? 'Uploading'
          : `Uploading ${current.toLocaleString('en-US')}/${totalCount.toLocaleString('en-US')}`,
      detail: null,
    }
  }

  if (summary.held.length > 0) {
    return {
      icon: 'paused',
      title:
        summary.held.length === 1
          ? '1 item waiting'
          : `${summary.held.length.toLocaleString('en-US')} items waiting`,
      detail: null,
    }
  }

  if (failedCount > 0 && doneCount === 0) {
    return {
      icon: 'failed',
      title:
        failedCount === 1
          ? 'Upload failed'
          : `${failedCount.toLocaleString('en-US')} uploads failed`,
      detail: null,
    }
  }

  if (failedCount > 0) {
    return {
      icon: 'failed',
      title: `${doneCount.toLocaleString('en-US')} uploaded · ${failedCount.toLocaleString('en-US')} failed`,
      detail: null,
    }
  }

  return {
    icon: 'done',
    title:
      doneCount === 1
        ? '1 upload complete'
        : `${doneCount.toLocaleString('en-US')} uploads complete`,
    detail: summary.total > 0 ? formatBytes(summary.total) : null,
  }
}

/** Single-line transfer metrics shown under the progress bar while active or paused. */
export function dockProgressDetail(
  summary: BatchSummary,
  aggregateSpeed: number | null
): {
  readonly percent: number
  readonly metrics: string
} {
  const percent =
    summary.total > 0
      ? Math.min(100, Math.round((summary.sent / summary.total) * 100))
      : 0
  const speed = aggregateSpeed ?? summary.sending?.speed ?? null
  const eta =
    summary.going && speed
      ? etaLabel((summary.total - summary.sent) / speed)
      : null
  const parts = [
    `${formatBytes(summary.sent)} / ${formatBytes(summary.total)}`,
    summary.going && speed ? formatSpeed(speed) : null,
    eta,
  ].filter(Boolean)
  return { percent, metrics: parts.join(' · ') }
}

/** Orders active, paused, and failed items to the top while transfers are running. */
export function dockRows(
  summary: BatchSummary,
  filter: DockFilter
): readonly TrayFile[] {
  const resolved =
    filter === 'failed' && summary.failedCount > 0 ? 'failed' : 'all'
  const pinActive =
    summary.going || summary.pausedCount > 0 || summary.failedCount > 0
  return filterTrayFiles(summary.newest, resolved, pinActive)
}

/** True when closing the dock will not abandon any in-flight or pending transfer. */
export function canDismissWithoutConfirm(
  summary: BatchSummary,
  scan: FolderScanActivity
): boolean {
  return !scan && !summary.hasPending
}

/**
 * Builds the dock's batch summary while ensuring any earlier-batch transfer
 * that is still sending, waiting, paused, or held stays visible and actionable.
 */
export function dockSummary(
  trayFiles: readonly TrayFile[],
  batch: number,
  batchRootFolder: { readonly id: string; readonly name: string } | null
): BatchSummary {
  const hasEarlierPending = trayFiles.some(
    (file) =>
      file.batch !== batch &&
      (file.status === 'sending' ||
        file.status === 'waiting' ||
        file.status === 'paused' ||
        file.status === 'held')
  )
  if (!hasEarlierPending) {
    return batchSummary(trayFiles, batch, batchRootFolder)
  }
  const normalized = trayFiles.map((file) =>
    file.batch !== batch &&
    (file.status === 'sending' ||
      file.status === 'waiting' ||
      file.status === 'paused' ||
      file.status === 'held')
      ? { ...file, batch }
      : file
  )
  return batchSummary(normalized, batch, batchRootFolder)
}

export interface CancelConfirmTarget {
  readonly kind: 'scan' | 'pending'
  readonly activityId: number
  readonly scanCancel: (() => void) | null
}

/** Identifies the exact active scan or pending batch a cancel prompt belongs to. */
export function cancelConfirmTarget(
  summary: BatchSummary,
  activityId: number,
  scan: FolderScanActivity
): CancelConfirmTarget | null {
  if (scan) return { kind: 'scan', activityId, scanCancel: scan.cancel }
  if (summary.hasPending) {
    return { kind: 'pending', activityId, scanCancel: null }
  }
  return null
}

/** True only while the open cancel confirmation still matches the same scan or batch. */
export function isConfirmStillActive(
  confirmed: CancelConfirmTarget | null,
  current: CancelConfirmTarget | null
): boolean {
  if (!confirmed || !current) return false
  return (
    confirmed.kind === current.kind &&
    confirmed.activityId === current.activityId &&
    confirmed.scanCancel === current.scanCancel
  )
}

/**
 * Whether the corner upload dock should be shown. Stays hidden on `/dashboard/upload`,
 * stays dismissed across deletions/clears until new work starts (`activityId`), and
 * always opens during an active global folder scan.
 */
export function isDockVisible(
  onUploadPage: boolean,
  newestCount: number,
  activityId: number,
  dismissedActivity: number,
  scan: FolderScanActivity
): boolean {
  if (onUploadPage) return false
  if (scan !== null) return true
  return newestCount > 0 && activityId > dismissedActivity
}
