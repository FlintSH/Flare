import type { FolderScanActivity } from '@/lib/uploads/activity'
import type { PauseState, TrayFile } from '@/lib/uploads/tray'
import { formatBytes } from '@/lib/utils'

import {
  type BatchState,
  type BatchStatus,
  type BatchSummary,
  batchStatus,
  filterTrayFiles,
  pace,
  percentDone,
} from './batch-summary'

export type DockFilter = 'all' | 'failed'

export type DockHeading = Omit<BatchStatus, 'state'> & {
  readonly state: BatchState | 'scan'
}

/** The collapsed bar cannot explain partial results. Only copy a full batch. */
export function canCopyCollapsed(summary: BatchSummary, heading: DockHeading) {
  return (
    heading.state === 'done' &&
    summary.done.length > 0 &&
    summary.done.length === summary.newest.length
  )
}

/**
 * The Upload page's status, short enough for the dock. No speed or time while
 * uploading: the heading is a live region, and the progress line shows both.
 */
export function dockHeading(
  summary: BatchSummary,
  pause: PauseState,
  scan: FolderScanActivity
): DockHeading {
  if (scan)
    return {
      state: 'scan',
      title: 'Scanning folder…',
      detail: `${scan.found.toLocaleString('en-US')} found`,
    }
  const { state, title, detail } = batchStatus(summary, pause, null)
  if (state === 'done' || state === 'failed') return { state, title, detail }
  const left = summary.waiting + summary.pausedCount
  return {
    state,
    title,
    detail:
      state !== 'uploading' && left
        ? `${left.toLocaleString('en-US')} left`
        : null,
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
  return {
    percent: percentDone(summary),
    metrics: [
      `${formatBytes(summary.sent)} / ${formatBytes(summary.total)}`,
      ...(summary.going ? pace(summary, aggregateSpeed) : []),
    ]
      .filter(Boolean)
      .join(' · '),
  }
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
