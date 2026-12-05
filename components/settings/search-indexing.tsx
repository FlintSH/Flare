'use client'

import { useState } from 'react'

import { useQuery, useQueryClient } from '@tanstack/react-query'

import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'

import { apiRequest } from '@/lib/client/request'
import type {
  SearchIndexAccount,
  SearchIndexStatus,
} from '@/lib/search/visual/indexer'

import { useToast } from '@/hooks/use-toast'

const count = (value: number) => value.toLocaleString()
const megabytes = (bytes: number) => `${Math.round(bytes / 1e6)} MB`

/** The model's state, only when it needs saying. */
function ModelLine({ status }: { status: SearchIndexStatus['visualSearch'] }) {
  const { model } = status
  if (model.status === 'downloading')
    return (
      <p className="text-sm text-muted-foreground" role="status">
        Downloading the model: {megabytes(model.receivedBytes)} of{' '}
        {megabytes(model.totalBytes)}
      </p>
    )
  if (model.status === 'failed')
    return (
      <p className="text-sm text-destructive" role="status">
        The model could not be downloaded: {model.error}. Flare tries again
        within 15 minutes.
      </p>
    )
  if (model.status === 'missing')
    return (
      <p className="text-sm text-muted-foreground" role="status">
        The model download is starting.
      </p>
    )
  return null
}

function Meter({
  label,
  done,
  total,
}: {
  label: string
  done: number
  total: number
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-4 text-sm">
        <span>{label}</span>
        <span className="tabular-nums text-muted-foreground">
          {count(done)} of {count(total)}
        </span>
      </div>
      <Progress
        value={total ? (done / total) * 100 : 100}
        aria-label={`${label}: ${count(done)} of ${count(total)}`}
      />
    </div>
  )
}

function accountName(account: { name: string | null; email: string | null }) {
  return account.name || account.email || 'Unnamed account'
}

/** Which accounts' files are waiting or failed. */
function Accounts({
  accounts,
  total,
}: {
  accounts: SearchIndexAccount[]
  total: number
}) {
  return (
    <div className="space-y-1.5">
      <h4 className="text-sm font-medium">By account</h4>
      <ul className="divide-y rounded-md border text-sm">
        {accounts.map((account) => (
          <li
            key={account.id}
            className="flex items-baseline justify-between gap-4 px-3 py-2"
          >
            <span className="min-w-0 truncate">
              {accountName(account)}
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
      <h4 className="text-sm font-medium">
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
                  {accountName(failure.account)}
                </span>
              )}
            </div>
            <p className="break-words text-muted-foreground">
              {failure.retrying &&
                (failure.attempts > 0
                  ? `Will try again, ${failure.attempts} of ${maxAttempts} tries failed: `
                  : 'Queued again. Last time: ')}
              {failure.error}
            </p>
          </li>
        ))}
      </ul>
      {failed > 0 && (
        <p className="text-pretty text-sm text-muted-foreground">
          <strong className="font-medium">Index existing files</strong> tries
          these again.
        </p>
      )}
    </div>
  )
}

// Follows indexing and downloads while they run.
function refetchInterval(current: SearchIndexStatus | undefined) {
  if (!current) return false
  const active =
    current.queued > 0 ||
    (current.visualSearch.enabled &&
      current.visualSearch.model.status !== 'ready')
  return active ? 3000 : false
}

function actionTitle(method: 'POST' | 'DELETE', queued: number | undefined) {
  if (method === 'DELETE') return 'Indexing stopped'
  return queued
    ? `${count(queued)} files queued for indexing`
    : 'Every file is already indexed'
}

function IndexControls({
  queued,
  disabled,
  nothingMissing,
  onAct,
}: {
  queued: number
  disabled: boolean
  nothingMissing: boolean
  onAct: (method: 'POST' | 'DELETE') => void
}) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      {queued > 0 ? (
        <>
          <p className="text-sm text-muted-foreground" role="status">
            {count(queued)} waiting
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() => onAct('DELETE')}
          >
            Stop
          </Button>
        </>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || nothingMissing}
          onClick={() => onAct('POST')}
        >
          Index existing files
        </Button>
      )}
    </div>
  )
}

/**
 * Progress of search indexing across the instance, and the action that
 * indexes files uploaded before a kind of search was turned on. It reads the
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
  const STATUS_KEY = ['settings', 'search-index', saved.visualSearch, saved.ocr]
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const [busy, setBusy] = useState(false)
  const { data: status } = useQuery({
    queryKey: STATUS_KEY,
    queryFn: () => apiRequest<SearchIndexStatus>('/api/settings/search-index'),
    // Follows indexing and downloads while they run.
    refetchInterval: (query) => refetchInterval(query.state.data),
  })

  if (!status) return null
  const { visualSearch, ocr, queued, failures, accounts } = status
  if (!visualSearch.enabled && !ocr.enabled) return null

  const missing =
    (visualSearch.enabled ? visualSearch.files - visualSearch.indexed : 0) +
    (ocr.enabled ? ocr.files - ocr.read : 0)

  async function act(method: 'POST' | 'DELETE') {
    setBusy(true)
    try {
      const answer = await apiRequest<{
        queued?: number
        cleared?: number
        status: SearchIndexStatus
      }>('/api/settings/search-index', { method })
      queryClient.setQueryData(STATUS_KEY, answer.status)
      toast({ title: actionTitle(method, answer.queued) })
    } catch (error) {
      toast({
        title: 'Could not change indexing',
        description: error instanceof Error ? error.message : undefined,
        variant: 'destructive',
      })
    }
    setBusy(false)
  }

  return (
    <div className="space-y-4 border-t pt-6">
      {visualSearch.enabled && <ModelLine status={visualSearch} />}
      <div className="space-y-0.5">
        <h3 className="text-sm font-medium leading-none">Existing files</h3>
        <p className="text-pretty text-sm text-muted-foreground">
          New uploads are indexed as they arrive. Files uploaded before are
          indexed in the background, newest first.
        </p>
      </div>
      <div className="space-y-3">
        {visualSearch.enabled && (
          <Meter
            label="Images and videos"
            done={visualSearch.indexed}
            total={visualSearch.files}
          />
        )}
        {ocr.enabled && (
          <Meter label="Text in images" done={ocr.read} total={ocr.files} />
        )}
      </div>
      <IndexControls
        queued={queued}
        disabled={!canManage || busy}
        nothingMissing={missing <= 0}
        onAct={(method) => void act(method)}
      />
      {queued > 0 && accounts.length > 0 && (
        <Accounts accounts={accounts} total={status.accountCount} />
      )}
      {failures.length > 0 ? (
        <Failures status={status} />
      ) : (
        status.failed > 0 && (
          <p className="text-pretty text-sm text-muted-foreground">
            {count(status.failed)} {status.failed === 1 ? 'file' : 'files'}{' '}
            could not be indexed.{' '}
            <strong className="font-medium">Index existing files</strong> tries
            them again.
          </p>
        )
      )}
    </div>
  )
}
