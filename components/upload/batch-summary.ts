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

/** "about 12 s left", "about 3 min left". */
function remaining(seconds: number) {
  if (!Number.isFinite(seconds) || seconds <= 0) return null
  if (seconds < 60) return `about ${Math.max(1, Math.round(seconds))} s left`
  if (seconds < 3600) return `about ${Math.round(seconds / 60)} min left`
  return `about ${Math.round(seconds / 360) / 10} h left`
}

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

/** The batch's heading: where it stands, and the quieter detail beside it. */
export function batchStatus(
  summary: BatchSummary,
  pause: PauseState,
  aggregateSpeed: number | null
): [string, string | null] {
  const {
    held,
    going,
    done,
    failedCount,
    pausedCount,
    newest,
    sending,
    total,
    sent,
    failed,
    waiting,
  } = summary
  const speed = aggregateSpeed ?? sending?.speed ?? null
  if (summary.singleFailure && !queueIsPaused(summary, pause))
    return ['Upload failed', null]
  if (summary.retrying && pause.kind === 'none') return ['Retrying…', null]
  if (held.length) return [`${filesLabel(held.length)} waiting`, null]
  if (pause.kind === 'offline') {
    const rest = waiting + pausedCount
    return [
      'Offline',
      [
        'waiting to reconnect',
        done.length ? `${done.length.toLocaleString('en-US')} uploaded` : null,
        rest ? `${rest.toLocaleString('en-US')} remaining` : null,
      ]
        .filter(Boolean)
        .join(' · '),
    ]
  }
  if (pause.kind === 'user' || (pausedCount > 0 && !going)) {
    const rest = waiting + pausedCount
    return [
      'Paused',
      [
        done.length
          ? `${done.length.toLocaleString('en-US')} of ${newest.length.toLocaleString('en-US')} uploaded`
          : null,
        rest ? `${rest.toLocaleString('en-US')} remaining` : null,
      ]
        .filter(Boolean)
        .join(' · ') || null,
    ]
  }
  if (pause.kind === 'error') {
    const rest = waiting + pausedCount
    return [
      'Paused',
      rest
        ? `${rest.toLocaleString('en-US')} waiting`
        : `${failedCount} failed`,
    ]
  }
  if (going) {
    const completed = done.length + failedCount
    return [
      `Uploading ${Math.min(completed + 1, newest.length).toLocaleString('en-US')} of ${newest.length.toLocaleString('en-US')}`,
      [
        speed ? formatSpeed(speed) : null,
        speed ? remaining((total - sent) / speed) : null,
        pausedCount ? `${pausedCount} paused` : null,
      ]
        .filter(Boolean)
        .join(' · ') || null,
    ]
  }
  if (failed) {
    return [
      `${done.length.toLocaleString('en-US')} of ${newest.length.toLocaleString('en-US')} uploaded`,
      `${failedCount.toLocaleString('en-US')} failed`,
    ]
  }
  return [`${filesLabel(done.length)} uploaded`, formatBytes(total)]
}

/** The label of the button that copies the batch's links. */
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
  const percentDone = summary.total
    ? Math.min(100, Math.round((summary.sent / summary.total) * 100))
    : 0

  return {
    effectiveView,
    activeFilter,
    pinActiveFirst,
    showFilterStrip,
    showViewSwitch,
    showBatchProgress,
    percentDone,
  }
}
