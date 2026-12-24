import { formatSpeed } from '@/lib/uploads/speed'
import type { PauseState, TrayFile } from '@/lib/uploads/tray'
import { formatBytes } from '@/lib/utils'

/** Automatically switch to compact virtualized rows at this batch size. */
export const VIRTUAL_LIST_THRESHOLD = 25

export type StatusFilter = 'all' | 'active' | 'paused' | 'failed' | 'done'
export type ViewMode = 'auto' | 'grid' | 'list'

export const filesLabel = (count: number) =>
  `${count.toLocaleString('en-US')} ${count === 1 ? 'file' : 'files'}`

export const linksLabel = (count: number) =>
  `${count.toLocaleString('en-US')} ${count === 1 ? 'link' : 'links'}`

function timeLeft(seconds: number) {
  if (!Number.isFinite(seconds) || seconds <= 0) return null
  if (seconds < 60) return `about ${Math.max(1, Math.round(seconds))} s left`
  if (seconds < 3600) return `about ${Math.round(seconds / 60)} min left`
  return `about ${Math.round(seconds / 360) / 10} h left`
}

/** The speed and the time left, or nothing before there is a speed. */
export function pace(
  { sending, total, sent }: BatchSummary,
  aggregateSpeed: number | null
) {
  const speed = aggregateSpeed ?? sending?.speed
  return speed ? [formatSpeed(speed), timeLeft((total - sent) / speed)] : []
}

export const percentDone = ({ sent, total }: BatchSummary) =>
  total ? Math.min(100, Math.round((sent / total) * 100)) : 0

/** Single-pass summary of the newest batch so 1,000+ file batches stay fast. */
export function batchSummary(
  trayFiles: readonly TrayFile[],
  batch: number,
  batchRootFolder: { readonly id: string; readonly name: string } | null
) {
  const newest: TrayFile[] = []
  const earlier: TrayFile[] = []
  const done: TrayFile[] = []
  const publicDone: TrayFile[] = []
  const held: TrayFile[] = []
  let sending: TrayFile | undefined
  let finishingCount = 0
  let retryingCount = 0
  let sendingCount = 0
  let failed: TrayFile | undefined
  let failedCount = 0
  let retryableFailedCount = 0
  let pausedCount = 0
  let waitingCount = 0
  let total = 0
  let sent = 0
  let finished = false
  let fallbackFolder: { id: string; name: string } | undefined

  for (const file of trayFiles) {
    if (file.status === 'done' || file.status === 'failed') finished = true
    if (file.batch !== batch) {
      earlier.push(file)
      continue
    }
    newest.push(file)
    total += file.size
    if (!fallbackFolder && file.outcome?.folder) {
      fallbackFolder = file.outcome.folder
    }
    if (file.result) {
      done.push(file)
      if (file.outcome?.visibility === 'PUBLIC' && file.result.id) {
        publicDone.push(file)
      }
    }
    switch (file.status) {
      case 'done':
        sent += file.size
        break
      case 'sending':
        sending ??= file
        if (file.retrying) retryingCount += 1
        else if (file.uploaded >= file.size) finishingCount += 1
        sendingCount += 1
        sent += file.uploaded
        break
      case 'paused':
        pausedCount += 1
        sent += file.uploaded
        break
      case 'waiting':
        waitingCount += 1
        sent += file.uploaded
        break
      case 'held':
        held.push(file)
        break
      case 'failed':
        failed ??= file
        failedCount += 1
        if (!file.final) retryableFailedCount += 1
        break
    }
  }
  earlier.reverse()
  const canPause = sendingCount > finishingCount || waitingCount > 0

  return {
    newest,
    earlier,
    done,
    held,
    sending,
    sendingCount,
    retrying: retryingCount > 0 && retryingCount === sendingCount,
    failed,
    failedCount,
    singleFailure: newest.length === 1 && failedCount === 1,
    retryableFailedCount,
    pausedCount,
    waiting: waitingCount,
    total,
    sent,
    going: sendingCount > 0 || waitingCount > 0,
    canPause,
    finishingCount,
    hasPending: canPause || pausedCount > 0 || held.length > 0,
    publicDone,
    batchFolder: batchRootFolder ?? fallbackFolder,
    finished,
  }
}

export type BatchSummary = ReturnType<typeof batchSummary>

// A lone failure has its own Retry action, which also clears the error pause.
export function queueIsPaused(summary: BatchSummary, pause: PauseState) {
  return (
    (pause.kind !== 'none' &&
      !(
        pause.kind === 'error' &&
        summary.singleFailure &&
        pause.key === summary.failed?.key
      )) ||
    (summary.pausedCount > 0 && !summary.going)
  )
}

export type BatchState = 'uploading' | 'paused' | 'offline' | 'done' | 'failed'

export interface BatchStatus {
  readonly state: BatchState
  readonly title: string
  readonly detail: string | null
}

export function batchStatus(
  summary: BatchSummary,
  pause: PauseState,
  aggregateSpeed: number | null
): BatchStatus {
  const { held, going, done, failedCount, pausedCount, newest } = summary
  const count = (value: number) => value.toLocaleString('en-US')
  const joined = (...parts: (string | null | false)[]) =>
    parts.filter(Boolean).join(' · ') || null
  const rest = summary.waiting + pausedCount
  if (summary.singleFailure && !queueIsPaused(summary, pause))
    return { state: 'failed', title: 'Upload failed', detail: null }
  if (summary.retrying && pause.kind === 'none')
    return { state: 'uploading', title: 'Retrying…', detail: null }
  if (held.length)
    return {
      state: 'paused',
      title: `${filesLabel(held.length)} waiting`,
      detail: null,
    }
  if (pause.kind === 'offline')
    return {
      state: 'offline',
      title: 'Offline',
      detail: joined(
        'waiting to reconnect',
        done.length > 0 && `${count(done.length)} uploaded`,
        rest > 0 && `${count(rest)} remaining`
      ),
    }
  if (pause.kind === 'user' || (pausedCount > 0 && !going))
    return {
      state: 'paused',
      title: 'Paused',
      detail: joined(
        done.length > 0 &&
          `${count(done.length)} of ${count(newest.length)} uploaded`,
        rest > 0 && `${count(rest)} remaining`
      ),
    }
  if (pause.kind === 'error')
    return {
      state: 'failed',
      title: 'Paused',
      detail: rest ? `${count(rest)} waiting` : `${count(failedCount)} failed`,
    }
  if (going) {
    const current = Math.min(done.length + failedCount + 1, newest.length)
    return {
      state: 'uploading',
      title: `Uploading ${count(current)} of ${count(newest.length)}`,
      detail: joined(
        ...pace(summary, aggregateSpeed),
        pausedCount > 0 && `${count(pausedCount)} paused`
      ),
    }
  }
  if (failedCount)
    return {
      state: 'failed',
      title: `${count(done.length)} of ${count(newest.length)} uploaded`,
      detail: `${count(failedCount)} failed`,
    }
  return {
    state: 'done',
    title: `${filesLabel(done.length)} uploaded`,
    detail: formatBytes(summary.total),
  }
}

export function copyLabelFor(done: number, newest: number) {
  if (done < newest)
    return `Copy ${done.toLocaleString('en-US')} of ${linksLabel(newest)}`
  return done === 1 ? 'Copy link' : `Copy ${linksLabel(done)}`
}

function livePriority(status: TrayFile['status']): number {
  switch (status) {
    case 'sending':
      return 0
    case 'paused':
      return 1
    case 'failed':
      return 2
    case 'waiting':
      return 3
    case 'held':
      return 4
    case 'done':
      return 5
  }
}

export function resolveStatusFilter(
  filter: StatusFilter,
  summary: BatchSummary
): StatusFilter {
  if (filter === 'active' && summary.sendingCount + summary.waiting === 0)
    return 'all'
  if (filter === 'paused' && summary.pausedCount === 0) return 'all'
  if (filter === 'failed' && summary.failedCount === 0) return 'all'
  if (filter === 'done' && summary.done.length === 0) return 'all'
  return filter
}

export function filterTrayFiles(
  rows: readonly TrayFile[],
  filter: StatusFilter,
  pinActiveFirst: boolean
): readonly TrayFile[] {
  const filtered =
    filter === 'all'
      ? rows
      : rows.filter((file) => {
          if (filter === 'active')
            return file.status === 'sending' || file.status === 'waiting'
          if (filter === 'paused') return file.status === 'paused'
          if (filter === 'failed') return file.status === 'failed'
          return file.status === 'done'
        })
  if (!pinActiveFirst || filter !== 'all') return filtered
  return [...filtered].sort(
    (a, b) => livePriority(a.status) - livePriority(b.status)
  )
}

export function deriveBatchViewState(
  summary: BatchSummary,
  pause: PauseState,
  statusFilter: StatusFilter,
  viewMode: ViewMode
) {
  const isPaused =
    pause.kind !== 'none' || (summary.pausedCount > 0 && !summary.going)
  const effectiveView: 'grid' | 'list' =
    viewMode === 'auto'
      ? summary.newest.length >= VIRTUAL_LIST_THRESHOLD
        ? 'list'
        : 'grid'
      : viewMode
  const pinActiveFirst =
    effectiveView === 'list' &&
    (summary.going || summary.pausedCount > 0 || summary.failedCount > 0)
  // A filter that returns every item just repeats All. A hidden filter
  // must not conceal files when a retry changes the mix of states.
  const count = summary.newest.length
  const showFilterStrip =
    (count > 12 || summary.failedCount > 0 || summary.pausedCount > 0) &&
    [
      summary.sendingCount + summary.waiting,
      summary.failedCount,
      summary.pausedCount,
      summary.done.length,
    ].some((total) => total > 0 && total < count)
  const activeFilter = showFilterStrip
    ? resolveStatusFilter(statusFilter, summary)
    : 'all'
  const showViewSwitch = summary.newest.length > 4
  const showBatchProgress =
    (summary.going || isPaused) &&
    summary.total > 0 &&
    summary.newest.length > 1

  return {
    effectiveView,
    activeFilter,
    pinActiveFirst,
    showFilterStrip,
    showViewSwitch,
    showBatchProgress,
    percentDone: percentDone(summary),
  }
}
