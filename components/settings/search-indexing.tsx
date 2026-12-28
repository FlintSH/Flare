import { useEffect, useRef, useState } from 'react'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, CircleCheck } from 'lucide-react'

import {
  JustFinished,
  Meter,
  NowIndexing,
  Throughput,
  accountLabel,
} from '@/components/settings/indexing-live'
import {
  count,
  timeLeft,
  useRunningNumber,
} from '@/components/settings/indexing-numbers'
import { Button } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import { Skeleton } from '@/components/ui/skeleton'

import { apiRequest, errorMessage } from '@/lib/client/request'
import type { SearchIndexLive } from '@/lib/search/activity'
import type {
  SearchIndexAccount,
  SearchIndexStatus,
} from '@/lib/search/visual/indexer'

import { toastError } from '@/hooks/toast-error'
import { usePermissions } from '@/hooks/use-permissions'
import { useRememberedExpansion } from '@/hooks/use-remembered-expansion'
import { toast } from '@/hooks/use-toast'

const megabytes = (bytes: number) => `${Math.round(bytes / 1e6)} MB`

type ModelStatus = SearchIndexStatus['ocr']['model']

/** A model's state, only when it needs saying. */
function ModelLine({
  model,
  purpose,
}: {
  model: ModelStatus
  purpose: string
}) {
  if (model.status === 'downloading')
    return (
      <Meter
        label={`Downloading the ${purpose} model`}
        done={model.receivedBytes}
        total={model.totalBytes}
        format={megabytes}
        running
      />
    )
  if (model.status === 'failed')
    return (
      <p className="text-sm text-destructive" role="status">
        The {purpose} model could not be downloaded: {model.error}. Flare tries
        again within 15 minutes.
      </p>
    )
  if (model.status === 'missing')
    return (
      <p className="text-sm text-muted-foreground" role="status">
        The {purpose} model download is starting.
      </p>
    )
  return null
}

/** Which accounts' files are waiting or failed. */
function Accounts({
  accounts,
  total,
}: {
  accounts: SearchIndexAccount[]
  total: number
}) {
  if (accounts.length === 0) return null
  return (
    <div className="space-y-1.5">
      <h4 className="text-sm font-semibold">By account</h4>
      <ul className="divide-y rounded-md border text-sm">
        {accounts.map((account) => (
          <li
            key={account.id}
            className="flex items-baseline justify-between gap-4 px-3 py-2"
          >
            <span className="min-w-0 truncate">
              {accountLabel(account)}
              {account.name && account.email && (
                <span className="text-muted-foreground"> {account.email}</span>
              )}
            </span>
            <span className="shrink-0 tabular-nums text-muted-foreground">
              {[
                account.waiting > 0 && `${count(account.waiting)} waiting`,
                account.failed > 0 && `${count(account.failed)} failed`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </li>
        ))}
      </ul>
      {total > accounts.length && (
        <p className="text-sm text-muted-foreground">
          and {count(total - accounts.length)} more accounts
        </p>
      )}
    </div>
  )
}

/** The latest files that failed, with the reason. */
function Failures({ status }: { status: SearchIndexStatus }) {
  const { failures, failed, maxAttempts } = status
  return (
    <div className="space-y-1.5">
      <h4 className="text-sm font-semibold">
        {failed > 0
          ? `${count(failed)} ${failed === 1 ? 'file' : 'files'} could not be indexed`
          : 'Recent failures'}
      </h4>
      <ul className="divide-y rounded-md border text-sm">
        {failures.map((failure) => (
          <li key={failure.fileId} className="space-y-0.5 px-3 py-2">
            <div className="flex items-baseline justify-between gap-4">
              <span className="min-w-0 truncate font-medium">
                {failure.fileName}
              </span>
              {failure.account && (
                <span className="min-w-0 shrink truncate text-muted-foreground">
                  {accountLabel(failure.account)}
                </span>
              )}
            </div>
            <p className="break-words text-muted-foreground">
              {failure.retrying &&
                (failure.attempts > 0
                  ? `Will try again, ${failure.attempts} of ${maxAttempts} tries failed: `
                  : 'Queued again. Last time: ')}
              {failure.paused && 'Paused. Last time: '}
              {failure.error}
            </p>
          </li>
        ))}
      </ul>
      {failed > 0 && (
        <p className="max-w-prose text-pretty text-sm leading-relaxed text-muted-foreground">
          <strong className="font-medium">Index existing files</strong> tries
          these again.
        </p>
      )}
    </div>
  )
}

/** Files waiting, the pace, and the time left, as they change. */
function Progress({
  live,
  waitingForModel,
}: {
  live: SearchIndexLive
  waitingForModel: boolean
}) {
  const left = useRunningNumber(live.queued)
  const { perMinute } = live
  const parts = [`${count(left)} left`]
  if (waitingForModel && !perMinute) parts.push('waiting for the model')
  else if (perMinute) {
    parts.push(
      perMinute >= 1
        ? `${count(perMinute)} a minute`
        : `one every ${Math.round(60 / perMinute)} s`,
      timeLeft(live.queued, perMinute)
    )
  } else parts.push('starting')
  // Screen readers hear the count in steps of ten, not every second.
  const heard =
    live.queued > 10 ? Math.ceil(live.queued / 10) * 10 : live.queued
  return (
    <>
      <p className="text-pretty text-sm tabular-nums text-muted-foreground">
        {parts.join(' · ')}
      </p>
      <p className="sr-only" aria-live="polite">
        {live.queued > 10 ? `About ${count(heard)}` : count(heard)}{' '}
        {heard === 1 ? 'file' : 'files'} left to index
      </p>
    </>
  )
}

// The counts follow less often than the live view; downloads closely.
function statusInterval(
  current: SearchIndexStatus | undefined,
  running: boolean
) {
  if (!current) return false
  const downloading = [current.visualSearch, current.ocr].some(
    (kind) => kind.enabled && kind.model.status === 'downloading'
  )
  if (downloading) return 2000
  return current.queued > 0 || running ? 5000 : 30_000
}

function actionTitle(
  method: 'POST' | 'DELETE',
  answer: { queued?: number; status: SearchIndexStatus }
) {
  if (method === 'DELETE') return 'Indexing paused'
  if (answer.queued)
    return `${count(answer.queued)} ${answer.queued === 1 ? 'file' : 'files'} queued for indexing`
  return answer.status.queued
    ? 'Files are already queued'
    : 'Every file is already indexed'
}

// Files with nothing to read count too: choosing the button tries them
// again.
function missingFiles({ visualSearch, ocr }: SearchIndexStatus) {
  return (
    (visualSearch.enabled ? visualSearch.files - visualSearch.indexed : 0) +
    (ocr.enabled ? ocr.files - ocr.read : 0)
  )
}

function waitingForModel({ visualSearch, ocr }: SearchIndexStatus) {
  return [visualSearch, ocr].some(
    (kind) => kind.enabled && kind.model.status !== 'ready'
  )
}

function Models({ status }: { status: SearchIndexStatus }) {
  const { visualSearch, ocr } = status
  return (
    <>
      {visualSearch.enabled && (
        <ModelLine model={visualSearch.model} purpose="visual search" />
      )}
      {ocr.enabled && <ModelLine model={ocr.model} purpose="OCR" />}
    </>
  )
}

function indexSummary(status: SearchIndexStatus) {
  const models = [status.ocr, status.visualSearch].filter(
    (kind) => kind.enabled
  )
  if (models.some((kind) => kind.model.status === 'failed'))
    return 'Download failed'
  const counts = []
  if (status.queued) counts.push(`${count(status.queued)} left`)
  if (status.failed) counts.push(`${count(status.failed)} failed`)
  if (counts.length) return counts.join(' · ')
  if (waitingForModel(status)) return 'Preparing model'
  return missingFiles(status) ? 'Ready to index' : 'Up to date'
}

function Heading({
  queued,
  live,
  waitingForModel,
  missing,
  disabled,
  onPause,
}: {
  queued: number
  live: SearchIndexLive | undefined
  waitingForModel: boolean
  missing: number
  disabled: boolean
  onPause: () => void
}) {
  if (queued === 0)
    return missing > 0 ? (
      <p className="max-w-prose text-pretty text-sm leading-relaxed text-muted-foreground">
        New uploads are indexed automatically. Choose Index existing files to
        include older uploads.
      </p>
    ) : null
  return (
    <div className="flex items-center gap-3">
      <span className="relative flex h-2.5 w-2.5 shrink-0" aria-hidden>
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-60 motion-reduce:hidden" />
        <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-primary" />
      </span>
      <div className="min-w-0 flex-1">
        {live ? (
          <Progress live={live} waitingForModel={waitingForModel} />
        ) : (
          <span className="text-sm text-muted-foreground">
            {count(queued)} left
          </span>
        )}
      </div>
      {live && <Throughput spans={live.throughput} />}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled}
        onClick={onPause}
      >
        Pause
      </Button>
    </div>
  )
}

function Meters({
  status,
  running,
}: {
  status: SearchIndexStatus
  running: boolean
}) {
  const { visualSearch, ocr } = status
  return (
    <div className="space-y-3">
      {visualSearch.enabled && (
        <Meter
          label="Images and videos"
          done={visualSearch.indexed}
          total={visualSearch.files}
          running={running}
        />
      )}
      {ocr.enabled && (
        <Meter
          label="Text in images"
          done={ocr.read}
          older={ocr.older}
          total={ocr.files}
          running={running}
        >
          {ocr.older > 0 && (
            <p className="max-w-prose text-pretty text-sm leading-relaxed text-muted-foreground">
              <span
                className="mr-1.5 inline-block h-2 w-2 rounded-full bg-primary/45 align-middle"
                aria-hidden
              />
              {count(ocr.older)} can be read again more accurately.
            </p>
          )}
        </Meter>
      )}
    </div>
  )
}

function IndexAction({
  missing,
  disabled,
  onIndex,
}: {
  missing: number
  disabled: boolean
  onIndex: () => void
}) {
  if (missing <= 0)
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <CircleCheck className="h-4 w-4 text-success" />
        Every file is indexed.
      </p>
    )
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={disabled}
      onClick={onIndex}
    >
      Index existing files
    </Button>
  )
}

function FailedFiles({ status }: { status: SearchIndexStatus }) {
  if (status.failures.length > 0) return <Failures status={status} />
  if (status.failed === 0) return null
  return (
    <p className="max-w-prose text-pretty text-sm leading-relaxed text-muted-foreground">
      {count(status.failed)} {status.failed === 1 ? 'file' : 'files'} could not
      be indexed. <strong className="font-medium">Index existing files</strong>{' '}
      tries them again.
    </p>
  )
}

/** The indexing status and live view, and pausing or starting indexing. */
function useSearchIndex(
  saved: { visualSearch: boolean; ocr: boolean },
  expanded: boolean
) {
  const STATUS_KEY = ['settings', 'search-index', saved.visualSearch, saved.ocr]
  const LIVE_KEY = ['settings', 'search-index', 'live']
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState(false)
  const enabled = saved.visualSearch || saved.ocr

  const { data: cachedLive, dataUpdatedAt: liveUpdatedAt } = useQuery({
    queryKey: LIVE_KEY,
    queryFn: () =>
      apiRequest<SearchIndexLive>('/api/settings/search-index/live'),
    enabled: enabled && expanded,
    // Opening the panel always checks for work started or paused elsewhere.
    staleTime: 0,
    // Every second while files wait, so the view follows the work; slowly
    // otherwise, so indexing another administrator starts shows up here and
    // finished files leave the list.
    refetchInterval: (query) =>
      (query.state.data?.queued ?? 0) > 0 ? 1000 : 15_000,
  })

  const {
    data: status,
    dataUpdatedAt: statusUpdatedAt,
    isLoading,
  } = useQuery({
    queryKey: STATUS_KEY,
    queryFn: () => apiRequest<SearchIndexStatus>('/api/settings/search-index'),
    enabled,
    refetchInterval: (query) =>
      statusInterval(query.state.data, expanded && Boolean(cachedLive?.queued)),
  })

  // The summary keeps polling while closed. Don't let an older live snapshot
  // reverse its Start/Pause decision while the new request is in flight.
  const live =
    statusUpdatedAt > liveUpdatedAt &&
    Boolean(status?.queued) !== Boolean(cachedLive?.queued)
      ? undefined
      : cachedLive
  const running = expanded && (live?.queued ?? status?.queued ?? 0) > 0

  // Refresh the summary when work ends or the live panel closes.
  const wasRunning = useRef(false)
  useEffect(() => {
    if (wasRunning.current && !running)
      void queryClient.invalidateQueries({ queryKey: STATUS_KEY })
    wasRunning.current = running
  })

  async function act(method: 'POST' | 'DELETE') {
    setBusy(true)
    try {
      const answer = await apiRequest<{
        queued?: number
        status: SearchIndexStatus
      }>('/api/settings/search-index', { method })
      queryClient.setQueryData(STATUS_KEY, answer.status)
      await queryClient.invalidateQueries({ queryKey: LIVE_KEY })
      toast({ title: actionTitle(method, answer) })
    } catch (error) {
      toastError('Couldn’t change indexing', errorMessage(error))
    }
    setBusy(false)
  }

  return {
    status: enabled ? status : undefined,
    isLoading,
    live,
    running,
    busy,
    act,
  }
}

/**
 * Search indexing across the instance: how far each kind has come, what it
 * is doing this moment, and the action that indexes files uploaded before a
 * kind of search was turned on, or read by an older OCR model. It reads the
 * saved settings, so a change waiting in the save bar shows after saving.
 */
export function SearchIndexing({
  canManage,
  saved,
}: {
  canManage: boolean
  /** The saved switches, so saving them reads the status again. */
  saved: { visualSearch: boolean; ocr: boolean }
}) {
  const { user } = usePermissions()
  const [expanded, toggle] = useRememberedExpansion(
    `flare:search-index:${user?.id ?? 'anonymous'}`
  )
  const { status, isLoading, live, running, busy, act } = useSearchIndex(
    saved,
    expanded
  )
  // Hold the space for the collapsed row so the next switch stays put.
  if (isLoading)
    return (
      <div className="border-t pt-2" aria-busy="true">
        <div className="flex min-h-11 items-center justify-between">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-4 w-20" />
        </div>
      </div>
    )
  if (!status || !(status.visualSearch.enabled || status.ocr.enabled))
    return null
  const queued = live?.queued ?? status.queued
  const disabled = !canManage || busy
  const missing = missingFiles(status)

  return (
    <Collapsible
      open={expanded}
      onOpenChange={toggle}
      className="border-t pt-2"
    >
      <h3>
        <CollapsibleTrigger
          type="button"
          className="group flex min-h-11 w-full items-center gap-3 rounded-md text-left text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span>
            {expanded && queued > 0
              ? 'Indexing existing files'
              : 'Existing files'}
          </span>
          <span className="ml-auto text-right font-normal tabular-nums text-muted-foreground">
            {!expanded && indexSummary(status)}
          </span>
          <ChevronDown className="size-4 shrink-0 text-muted-foreground group-data-[state=open]:rotate-180" />
        </CollapsibleTrigger>
      </h3>
      <CollapsibleContent className="space-y-4 pt-2">
        <Models status={status} />
        <Heading
          queued={queued}
          missing={missing}
          live={live}
          waitingForModel={waitingForModel(status)}
          disabled={disabled}
          onPause={() => void act('DELETE')}
        />
        {running && <NowIndexing work={live?.now ?? []} />}
        <Meters status={status} running={running} />
        {queued === 0 && (
          <IndexAction
            missing={missing}
            disabled={disabled}
            onIndex={() => void act('POST')}
          />
        )}
        <JustFinished recent={live?.recent ?? []} />
        {queued > 0 && (
          <Accounts accounts={status.accounts} total={status.accountCount} />
        )}
        <FailedFiles status={status} />
      </CollapsibleContent>
    </Collapsible>
  )
}
