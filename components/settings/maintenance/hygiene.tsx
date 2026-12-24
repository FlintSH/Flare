import type { ReactNode } from 'react'

import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { Badge } from '@/components/ui/badge'
import { CardTitle } from '@/components/ui/card'

import type {
  HygieneSummary,
  MaintenanceHistoryEntry,
} from '@/lib/maintenance/types'
import { formatBytes } from '@/lib/utils'

import { timestamp } from './format'
import { ActionButton, type Controls, Disclosure, SearchLink } from './shared'

function Row({
  title,
  detail,
  children,
}: {
  title: string
  detail: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
      <div className="min-w-0">
        <h4 className="font-medium">{title}</h4>
        <div className="mt-1 text-xs leading-5 text-muted-foreground">
          {detail}
        </div>
      </div>
      {children && (
        <div className="flex flex-wrap items-center gap-2">{children}</div>
      )}
    </div>
  )
}

function Expired({ records }: { records: HygieneSummary['expiredRecords'] }) {
  const labels = {
    browserSessions: 'Browser sessions',
    authChallenges: 'Sign-in challenges',
    authRateLimits: 'Sign-in rate limits',
    emailTokens: 'Email tokens',
    emailRateLimits: 'Email rate limits',
    agentTransfers: 'Agent transfers',
    oauthCodes: 'OAuth codes',
    unusedOAuthClients: 'Unused OAuth clients',
    expiredAgentTokens: 'Agent tokens',
    expiredExports: 'Exports',
  }
  return (
    <Disclosure
      label={`${records.total} expired ${records.total === 1 ? 'record' : 'records'}`}
      className="gap-3 text-xs"
    >
      <dl className="grid gap-x-6 sm:grid-cols-2">
        {Object.entries(labels).map(([field, label]) => (
          <div key={field} className="flex justify-between gap-4">
            <dt>{label}</dt>
            <dd>{records[field as keyof typeof labels]}</dd>
          </div>
        ))}
      </dl>
    </Disclosure>
  )
}

export function Hygiene({
  hygiene,
  controls,
}: {
  hygiene: HygieneSummary
  controls: Controls
}) {
  const {
    videoFrames: video,
    visualIndex: index,
    expiredRecords,
    unusedModels,
  } = hygiene
  const { disabled, run } = controls
  return (
    <section id="hygiene" className="scroll-mt-28">
      <CardTitle>Database &amp; cache hygiene</CardTitle>
      <div className="mt-2 divide-y border-y">
        <Row
          title="Video thumbnails"
          detail={`${video.cachedCount} cached · ${formatBytes(video.cachedBytes)} in database · ${video.failedCount} failed · ${video.stalePathCount} stale`}
        >
          {video.failedCount + video.stalePathCount > 0 && (
            <ActionButton
              disabled={disabled}
              onClick={() =>
                run({ action: 'clear_video_frames', mode: 'failed_only' })
              }
            >
              Retry failed videos
            </ActionButton>
          )}
          {video.cachedCount > 0 && (
            <ConfirmDialog
              trigger={
                <ActionButton disabled={disabled}>
                  Clear all thumbnails
                </ActionButton>
              }
              disabled={disabled}
              confirmLabel="Clear all thumbnails"
              destructive
              title="Clear all video thumbnails?"
              description="Flare clears all cached video thumbnails and failure markers. Thumbnails regenerate the next time someone opens a preview."
              onConfirm={() =>
                run({ action: 'clear_video_frames', mode: 'all' })
              }
            />
          )}
        </Row>
        <Row
          title="Visual search index"
          detail={`${index.rowCount.toLocaleString()} rows · ${formatBytes(index.totalBytes)} in database · ${index.outdatedModelCount} outdated`}
        >
          {index.outdatedModelCount > 0 && <SearchLink />}
        </Row>
        <Row
          title="Expired sessions, tokens & exports"
          detail={<Expired records={expiredRecords} />}
        >
          <ActionButton
            disabled={controls.storageDisabled || !expiredRecords.total}
            onClick={() => run({ action: 'prune_expired_records' })}
          >
            Prune expired
          </ActionButton>
        </Row>
        {unusedModels.length > 0 && (
          <Row
            title="Unused local ML models"
            detail={
              <ul>
                {unusedModels.map((model) => (
                  <li key={model.id}>
                    {model.name} · {model.purpose} · {formatBytes(model.bytes)}
                  </li>
                ))}
              </ul>
            }
          >
            <ConfirmDialog
              trigger={
                <ActionButton disabled={controls.storageDisabled}>
                  Remove unused models
                </ActionButton>
              }
              disabled={controls.storageDisabled}
              title="Remove unused models?"
              description="Flare deletes local copies of models for disabled features. Enabling those features again requires a new download."
              confirmLabel="Remove unused models"
              destructive
              onConfirm={() => run({ action: 'delete_unused_models' })}
            />
          </Row>
        )}
      </div>
    </section>
  )
}

const outcomes = {
  success: 'success',
  failure: 'danger',
  partial: 'warning',
} as const

export function History({ entries }: { entries: MaintenanceHistoryEntry[] }) {
  return (
    <section id="history" className="scroll-mt-28">
      <Disclosure
        label={
          <span className="text-lg font-semibold tracking-tight">
            Recent maintenance
          </span>
        }
      >
        {entries.length === 0 ? (
          <p className="text-muted-foreground">No maintenance runs yet.</p>
        ) : (
          <ul className="divide-y">
            {entries.map((entry) => (
              <li
                key={entry.id}
                className="flex items-start justify-between gap-3 py-3"
              >
                <div>
                  <p>{entry.summary}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {timestamp(entry.at)} · {entry.actorName}
                  </p>
                </div>
                <Badge
                  className="shrink-0 capitalize"
                  variant={outcomes[entry.outcome]}
                >
                  {entry.outcome}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </Disclosure>
    </section>
  )
}
