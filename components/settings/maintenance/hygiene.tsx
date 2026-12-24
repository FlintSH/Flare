import type { ReactNode } from 'react'

import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { CardTitle } from '@/components/ui/card'

import type { HygieneSummary } from '@/lib/maintenance/types'
import { formatBytes } from '@/lib/utils'

import { ActionButton, type Controls, SearchLink } from './shared'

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

export function Hygiene({
  hygiene,
  controls,
}: {
  hygiene: HygieneSummary
  controls: Controls
}) {
  const { videoFrames: video, visualIndex: index, unusedModels } = hygiene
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
