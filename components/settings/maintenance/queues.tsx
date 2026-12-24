import { useState } from 'react'

import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { CardTitle } from '@/components/ui/card'

import type {
  BlockedStorageDeletionItem,
  MaintenanceSnapshot,
  QueueStatus,
} from '@/lib/maintenance/types'
import { cn } from '@/lib/utils'

import { age, timestamp } from './format'
import { ActionButton, CheckRow, type Controls, SearchLink } from './shared'

const reasons = {
  unknown_target: 'Unknown storage provenance',
  target_changed: 'Storage target changed',
  stale_write_pending: 'Stale avatar write intent',
}

function BlockedDeletions({
  items,
  totalBlocked,
  controls,
}: {
  items: BlockedStorageDeletionItem[]
  totalBlocked: number
  controls: Controls
}) {
  const [selected, setSelected] = useState(new Set<string>())
  const dismissableItems = items.filter(
    (item) => item.reason !== 'stale_write_pending'
  )
  const ids = dismissableItems
    .filter((item) => selected.has(item.id))
    .map((item) => item.id)
  const disabled = !ids.length || controls.storageDisabled
  const countLabel =
    totalBlocked > items.length
      ? `${items.length} of ${totalBlocked}`
      : String(items.length)
  return (
    <details id="blocked-deletions" className="scroll-mt-28 border-b py-1">
      <summary className="min-h-11 cursor-pointer py-3 font-medium">
        Blocked storage deletions ({countLabel})
      </summary>
      <ul className="divide-y">
        {items.map((item) => {
          const inspectionOnly = item.reason === 'stale_write_pending'
          return (
            <li key={item.id}>
              <CheckRow
                checked={!inspectionOnly && selected.has(item.id)}
                disabled={inspectionOnly || controls.storageDisabled}
                onChange={(checked) => {
                  if (inspectionOnly) return
                  const next = new Set(selected)
                  if (checked) next.add(item.id)
                  else next.delete(item.id)
                  setSelected(next)
                }}
              >
                <span className="min-w-0">
                  <span className="block font-medium">
                    {reasons[item.reason]}
                  </span>
                  <span
                    className="block break-all font-mono text-xs"
                    title={item.path ?? undefined}
                  >
                    {item.path ?? 'Path redacted'}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {item.provider} · {timestamp(item.createdAt)}
                    {inspectionOnly &&
                      ' · Inspection only (stop writers before releasing via the operator runbook)'}
                  </span>
                </span>
              </CheckRow>
            </li>
          )
        })}
      </ul>
      {dismissableItems.length > 0 && (
        <div className="flex justify-end py-2">
          <ConfirmDialog
            trigger={
              <ActionButton disabled={disabled}>
                Dismiss selected ({ids.length})
              </ActionButton>
            }
            disabled={disabled}
            title={`Dismiss ${ids.length} blocked ${ids.length === 1 ? 'deletion' : 'deletions'}?`}
            description="This removes the selected jobs from the queue. Their stored objects will not be deleted by Flare."
            confirmLabel="Dismiss"
            destructive
            onConfirm={() => {
              controls.run({ action: 'dismiss_storage_deletions', ids })
              setSelected(new Set())
            }}
          />
        </div>
      )}
    </details>
  )
}

function QueueActions({
  queue,
  controls,
}: {
  queue: QueueStatus
  controls: Controls
}) {
  const id = queue.id
  if (id === 'search-index') return <SearchLink />
  const disabled =
    id === 'storage-deletion' || id === 'file-expiry' || id === 'data-exports'
      ? controls.storageDisabled
      : controls.disabled
  const lastRunFailed = Boolean(
    queue.lastFailedAt &&
    (!queue.lastSucceededAt || queue.lastFailedAt > queue.lastSucceededAt)
  )
  const hasWork =
    queue.pending > 0 ||
    queue.processing > 0 ||
    queue.failed > 0 ||
    lastRunFailed
  return (
    <>
      {queue.failed > 0 && id !== 'data-exports' && (
        <ActionButton
          disabled={disabled}
          onClick={() => controls.run({ action: 'retry_queue', queue: id })}
        >
          Retry failed
        </ActionButton>
      )}
      {hasWork && (
        <ActionButton
          variant="ghost"
          aria-label={`Wake ${queue.label}`}
          disabled={disabled}
          onClick={() => controls.run({ action: 'wake_worker', worker: id })}
        >
          Wake
        </ActionButton>
      )}
    </>
  )
}

function QueueRow({
  queue,
  checkedAt,
  controls,
}: {
  queue: QueueStatus
  checkedAt: string
  controls: Controls
}) {
  const status = queue.workerRunning
    ? 'Running'
    : !queue.workerRegistered
      ? '—'
      : queue.lastFailedAt &&
          (!queue.lastSucceededAt || queue.lastFailedAt > queue.lastSucceededAt)
        ? 'Last run failed'
        : 'Idle'
  const metrics = [
    ['Waiting', queue.pending, 'text-foreground'],
    ['Failed', queue.failed, 'text-destructive'],
    ['Blocked', queue.blocked, 'text-warning'],
  ] as const
  return (
    <tr className="max-sm:grid max-sm:grid-cols-[repeat(3,auto)_1fr] max-sm:items-center max-sm:gap-x-2 max-sm:py-2 sm:[&>*]:py-3">
      <th scope="row" className="pr-1 text-left font-medium max-sm:col-span-3">
        {queue.label}
        {queue.note && (
          <span className="block text-xs font-normal text-muted-foreground">
            {queue.note}
          </span>
        )}
      </th>
      {metrics.map(([label, count, tone]) => (
        <td
          key={label}
          className={cn(
            'text-right text-xs sm:pr-3 sm:text-sm',
            count ? `font-medium ${tone}` : 'text-muted-foreground'
          )}
        >
          {count} <span className="lowercase sm:hidden">{label}</span>
        </td>
      ))}
      <td className="text-xs text-muted-foreground max-sm:col-start-4 max-sm:row-start-1 max-sm:text-right">
        <span title={queue.lastRunAt ? timestamp(queue.lastRunAt) : undefined}>
          {status}
        </span>
        {queue.processing > 0 && (
          <span className="block">{queue.processing} active</span>
        )}
        {queue.oldestPendingAt && (
          <span className="block" title={timestamp(queue.oldestPendingAt)}>
            Oldest {age(queue.oldestPendingAt, checkedAt)}
          </span>
        )}
      </td>
      <td>
        <div className="flex flex-wrap items-center justify-end gap-1">
          <QueueActions queue={queue} controls={controls} />
        </div>
      </td>
    </tr>
  )
}

export function Queues({
  snapshot,
  controls,
}: {
  snapshot: MaintenanceSnapshot
  controls: Controls
}) {
  return (
    <section id="queues" className="scroll-mt-28">
      <CardTitle>Background queues &amp; workers</CardTitle>
      <table className="mt-3 w-full border-b max-sm:block">
        <thead className="text-right text-xs text-muted-foreground max-sm:sr-only">
          <tr className="border-b [&>*]:py-2 [&>*]:font-medium">
            <th className="text-left">Queue</th>
            <th className="pr-3">Waiting</th>
            <th className="pr-3">Failed</th>
            <th className="pr-3">Blocked</th>
            <th className="text-left">Status / Oldest</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y max-sm:block">
          {snapshot.queues.map((queue) => (
            <QueueRow
              key={queue.id}
              queue={queue}
              checkedAt={snapshot.checkedAt}
              controls={controls}
            />
          ))}
        </tbody>
      </table>
      {snapshot.blockedStorageDeletions.length > 0 && (
        <BlockedDeletions
          items={snapshot.blockedStorageDeletions}
          totalBlocked={
            snapshot.queues.find((q) => q.id === 'storage-deletion')?.blocked ??
            snapshot.blockedStorageDeletions.length
          }
          controls={controls}
        />
      )}
    </section>
  )
}
