import type { ReactNode } from 'react'

import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'

import type {
  MaintenanceSnapshot,
  StorageScanReport,
  TempUploadArtifact,
} from '@/lib/maintenance/types'
import { formatBytes } from '@/lib/utils'

import { usePermissions } from '@/hooks/use-permissions'

import { timestamp } from './format'
import { MountWarning, type ReviewKind } from './review'
import { ActionButton, type Controls, Disclosure } from './shared'

export type StorageActions = Controls & {
  cleanupDisabled: boolean
  review: (kind: ReviewKind) => void
}

export function CleanUploads({ actions }: { actions: StorageActions }) {
  return (
    <ConfirmDialog
      trigger={
        <ActionButton disabled={actions.cleanupDisabled}>Clean up</ActionButton>
      }
      title="Clean up abandoned uploads?"
      description="Flare removes expired upload sessions, leftover temporary files and abandoned multipart uploads. This cannot be undone."
      disabled={actions.cleanupDisabled}
      confirmLabel="Clean up"
      destructive
      onConfirm={() => actions.run({ action: 'clean_temp_uploads' })}
    />
  )
}

function DiskUsage({ snapshot }: { snapshot: MaintenanceSnapshot }) {
  const disk = snapshot.systems.disk
  const rows = [
    ['Tracked files', disk.trackedFilesBytes, 'bg-primary'],
    ['Data exports', disk.dataExportsBytes, 'bg-info'],
    ['ML models', disk.modelsBytes, 'bg-success'],
    ['Temporary uploads', disk.tempUploadsBytes, 'bg-muted-foreground'],
    ['Orphans (last scan)', disk.orphansBytes, 'bg-warning'],
  ] as const
  const total = rows.reduce((sum, [, bytes]) => sum + (bytes ?? 0), 0)
  return (
    <div className="space-y-3 rounded-xl bg-muted/30 p-3 sm:p-4">
      <div
        aria-hidden
        className="flex h-2 overflow-hidden rounded-full bg-muted"
      >
        {rows.map(
          ([label, bytes, color]) =>
            !!bytes && (
              <span
                key={label}
                className={color}
                style={{ width: `${(bytes / total) * 100}%` }}
              />
            )
        )}
      </div>
      <dl className="grid gap-x-8 gap-y-2 text-xs sm:grid-cols-2">
        {rows.map(
          ([label, bytes, color]) =>
            bytes !== null && (
              <div key={label} className="flex justify-between gap-2">
                <dt className="flex items-center gap-2 text-muted-foreground">
                  <span className={`size-2 rounded-sm ${color}`} />
                  {label}
                </dt>
                <dd className="font-medium">{formatBytes(bytes)}</dd>
              </div>
            )
        )}
      </dl>
      {snapshot.storageProvider === 'local' &&
        disk.localDiskFreeBytes !== null &&
        disk.localDiskTotalBytes !== null && (
          <p className="border-t pt-2 text-right text-xs text-muted-foreground">
            {formatBytes(disk.localDiskFreeBytes)} free of{' '}
            {formatBytes(disk.localDiskTotalBytes)} on local disk
          </p>
        )}
    </div>
  )
}

function Finding({
  label,
  metric,
  action,
  children,
}: {
  label: string
  metric: ReactNode
  action?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h4 className="font-medium">{label}</h4>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-x-4 gap-y-2 text-right">
          <span className="text-muted-foreground">{metric}</span>
          {action}
        </div>
      </div>
      {children && (
        <div className="mt-1 text-xs leading-5 text-muted-foreground">
          {children}
        </div>
      )}
    </div>
  )
}

const artifactKinds: Record<TempUploadArtifact['kind'], string> = {
  expired_chunk_session: 'Expired chunk sessions',
  orphaned_multipart_dir: 'Local multipart directories',
  temp_file: '.tmp files',
  s3_multipart_upload: 'Incomplete S3 uploads',
}

function Artifacts({ report }: { report: StorageScanReport }) {
  const counts = new Map<string, number>()
  for (const artifact of report.tempArtifacts) {
    const label = artifactKinds[artifact.kind]
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  return (
    <p>
      {report.tempArtifacts.length < report.tempArtifactsTotalCount &&
        'Sample · '}
      {Array.from(counts, ([label, count]) => `${label} (${count})`).join(
        ' · '
      )}
    </p>
  )
}

function ScanNotes({ report }: { report: StorageScanReport }) {
  const { can } = usePermissions()
  const notes = [
    report.skippedRecentCount > 0 &&
      `Skipped ${report.skippedRecentCount} modified in the last ${report.graceHours} hours.`,
    report.skippedSymlinks > 0 &&
      `Skipped ${report.skippedSymlinks} symbolic links.`,
    report.otherTargetFileCount > 0 &&
      `${report.otherTargetFileCount} ${report.otherTargetFileCount === 1 ? 'file stored' : 'files stored'} on another backend.`,
    report.unknownTargetFileCount > 0 &&
      `${report.unknownTargetFileCount} ${report.unknownTargetFileCount === 1 ? 'file has' : 'files have'} no recorded storage location and ${report.unknownTargetFileCount === 1 ? 'was' : 'were'} not checked.`,
    report.s3MultipartSupported === false &&
      'Incomplete S3 uploads could not be listed.',
  ].filter(Boolean)
  if (!notes.length && report.unrecognizedS3PrefixCount === 0) return null
  return (
    <div className="border-t pt-3 text-xs leading-5 text-muted-foreground">
      {notes.join(' ')}
      {report.unrecognizedS3PrefixCount > 0 && (
        <p>
          Unrecognized S3 prefixes left untouched (
          {report.unrecognizedS3PrefixCount})
          {can('content.read') && report.unrecognizedS3Prefixes.length > 0 && (
            <span className="block font-mono text-xs">
              {report.unrecognizedS3Prefixes
                .map((item) => item.prefix)
                .join(', ')}
            </span>
          )}
        </p>
      )}
    </div>
  )
}

function OrphanFinding({
  report,
  actions,
}: {
  report: StorageScanReport
  actions: StorageActions
}) {
  const delta = report.delta
  const { can } = usePermissions()
  return (
    <Finding
      label="Orphaned objects"
      metric={`${report.orphansTotalCount} · ${formatBytes(report.orphansTotalBytes)}`}
      action={
        report.orphans.length > 0 && (
          <ActionButton
            aria-label="Review orphaned objects"
            onClick={() => actions.review('orphans')}
          >
            Review
          </ActionButton>
        )
      }
    >
      {delta && delta.orphanCountDelta !== 0 && (
        <p>
          {delta.orphanCountDelta > 0 ? '+' : ''}
          {delta.orphanCountDelta} since {timestamp(delta.previousScannedAt)}
        </p>
      )}
      {can('content.read') &&
        report.orphans[0]?.path &&
        report.orphanPrefixes.slice(0, 3).map((item) => (
          <span className="mr-3 inline-block max-w-full" key={item.prefix}>
            <span className="font-mono text-xs">{item.prefix}</span> (
            {item.count})
          </span>
        ))}
      {report.orphansTotalCount > 0 && !report.orphans.length && (
        <p>Scan again to review remaining objects.</p>
      )}
    </Finding>
  )
}

function ScanRows({
  report,
  actions,
}: {
  report: StorageScanReport
  actions: StorageActions
}) {
  return (
    <>
      <OrphanFinding report={report} actions={actions} />
      <Finding
        label="Missing objects"
        metric={
          report.missingCheckSkipped
            ? 'Skipped (scan truncated)'
            : report.missingTotalCount
        }
        action={
          !report.missingCheckSkipped &&
          report.missingFiles.length > 0 && (
            <ActionButton
              aria-label="Review missing objects"
              onClick={() => actions.review('missing')}
            >
              Review
            </ActionButton>
          )
        }
      >
        {!report.missingCheckSkipped &&
          report.missingTotalCount > 0 &&
          !report.missingFiles.length &&
          'Scan again to review remaining records.'}
      </Finding>
      <Finding
        label="Abandoned upload artifacts"
        metric={`${report.tempArtifactsTotalCount} · ${formatBytes(report.tempArtifactsTotalBytes)}`}
        action={
          (report.tempArtifactsTotalCount > 0 ||
            report.s3MultipartTruncated) && <CleanUploads actions={actions} />
        }
      >
        {report.tempArtifactsTotalCount > 0 && <Artifacts report={report} />}
        {report.s3MultipartTruncated && (
          <p className="text-xs text-muted-foreground">
            More incomplete S3 uploads remain beyond the scan cap; run cleanup
            and scan again to continue.
          </p>
        )}
      </Finding>
    </>
  )
}

export function Storage({
  snapshot,
  actions,
  blocked,
  scanning,
  scan,
}: {
  snapshot: MaintenanceSnapshot
  actions: StorageActions
  blocked: string | null
  scanning: boolean
  scan: () => void
}) {
  const report = snapshot.lastScan
  const drift = snapshot.hygiene.quotaDrift
  return (
    <Card id="storage-scan" className="scroll-mt-28">
      <CardHeader className="gap-3 space-y-0 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1">
          <CardTitle>Storage integrity</CardTitle>
          <p>
            {snapshot.storageProvider === 'local' ? (
              <>
                Local filesystem (
                <span className="font-mono text-xs">uploads/</span>)
              </>
            ) : (
              snapshot.storageTargetSummary
            )}
          </p>
          <p className="text-xs text-muted-foreground" role="status">
            {scanning ? (
              <>
                <span className="mr-2 inline-block size-2 animate-pulse rounded-full bg-primary motion-reduce:hidden" />
                Scanning storage…
              </>
            ) : report ? (
              `Last scan ${timestamp(report.scannedAt)} · ${report.objectsScanned.toLocaleString()} objects checked`
            ) : (
              'Not scanned yet'
            )}
          </p>
        </div>
        <Button
          className="min-h-11 w-full sm:min-h-9 sm:w-auto"
          disabled={actions.storageDisabled}
          onClick={scan}
        >
          Scan storage
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        <DiskUsage snapshot={snapshot} />
        {report?.suspectedUnmount && <MountWarning />}
        {blocked && (
          <Alert variant="warning">
            <AlertDescription>{blocked}</AlertDescription>
          </Alert>
        )}
        <div className="divide-y">
          {report && <ScanRows report={report} actions={actions} />}
          <Finding
            label="Account quota drift"
            metric={`${drift.driftedUsers} ${drift.driftedUsers === 1 ? 'account' : 'accounts'} · ${drift.totalDeltaMb} MB`}
            action={
              drift.driftedUsers > 0 && (
                <ActionButton
                  disabled={actions.storageDisabled}
                  onClick={() => actions.run({ action: 'recalculate_quotas' })}
                >
                  Recalculate quotas
                </ActionButton>
              )
            }
          >
            {report && report.quotaDrifts.length > 0 && (
              <Disclosure label="Accounts at last scan">
                <ul className="divide-y">
                  {report.quotaDrifts.map((entry) => (
                    <li
                      key={entry.userId}
                      className="flex flex-wrap justify-between gap-x-2 py-1"
                    >
                      <span>{entry.label ?? 'Account redacted'}</span>
                      <span>
                        {entry.recordedMb} MB recorded · {entry.actualMb} MB
                        used
                      </span>
                    </li>
                  ))}
                </ul>
              </Disclosure>
            )}
          </Finding>
        </div>
        {report && <ScanNotes report={report} />}
      </CardContent>
    </Card>
  )
}
