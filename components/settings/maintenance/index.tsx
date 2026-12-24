import { useState } from 'react'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { Alert, AlertDescription } from '@/components/ui/alert'

import { RefusedRequest, apiRequest } from '@/lib/client/request'
import type { MaintenanceActionInput } from '@/lib/maintenance/schema'
import type {
  MaintenanceActionResult,
  MaintenanceSnapshot,
  StorageScanReport,
} from '@/lib/maintenance/types'
import Link from '@/lib/router/link'
import { formatBytes } from '@/lib/utils'

import { usePermissions } from '@/hooks/use-permissions'
import { toast } from '@/hooks/use-toast'

import { Hygiene } from './hygiene'
import { Queues } from './queues'
import { type ReviewKind, StorageReview } from './review'
import { ActionButton, type Controls } from './shared'
import { Attention, StatusStrip } from './status'
import { Storage } from './storage'
import { Systems } from './systems'

const endpoint = '/api/settings/maintenance'

async function request(input: MaintenanceActionInput | 'scan') {
  if (input === 'scan')
    return apiRequest<{
      scan: StorageScanReport
      snapshot: MaintenanceSnapshot
    }>(`${endpoint}/scan`, { method: 'POST' })
  return apiRequest<MaintenanceActionResult>(`${endpoint}/actions`, {
    body: input,
  })
}

export function Maintenance({
  active,
  storageDirty,
}: {
  active: boolean
  storageDirty: boolean
}) {
  const { user, can } = usePermissions()
  const queryKey = [
    'maintenance',
    user?.id,
    can('administrator'),
    can('users.read'),
    can('content.read'),
    can('settings.read'),
  ]
  const client = useQueryClient()
  const operation = useMutation({
    mutationFn: request,
    onMutate: () => client.cancelQueries({ queryKey }),
    onSuccess: (result) => {
      client.setQueryData(queryKey, result.snapshot)
      if ('scan' in result) {
        toast({
          title: result.scan.truncated
            ? 'Storage scan incomplete'
            : 'Storage scan complete',
          description: `${result.scan.objectsScanned.toLocaleString()} objects checked.`,
        })
        return
      }
      const details = [
        result.reclaimedBytes
          ? `${formatBytes(result.reclaimedBytes)} reclaimed`
          : null,
        result.skipped ? `${result.skipped} skipped` : null,
        result.failed ? `${result.failed} failed` : null,
        ...(result.skipReasons ?? []),
      ].filter(Boolean)
      toast({
        title: result.summary,
        description: details.join(' · '),
        variant: result.ok ? 'default' : 'destructive',
      })
    },
    onError: (error) => {
      toast({
        title: 'Maintenance request failed',
        description: error.message,
        variant: 'destructive',
      })
      void client.invalidateQueries({ queryKey })
    },
  })
  const { data, error, isFetching, refetch } = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      apiRequest<MaintenanceSnapshot>(endpoint, { signal }),
    enabled: active && !operation.isPending,
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    staleTime: 5000,
    gcTime: 0,
    retry: false,
  })
  if (!active) return null
  const refresh = () => void refetch()
  if (
    !data ||
    (error instanceof RefusedRequest && [401, 403].includes(error.status))
  ) {
    return error ? (
      <Alert variant="destructive">
        <AlertDescription>{error.message}</AlertDescription>
        <ActionButton className="mt-2" onClick={refresh} disabled={isFetching}>
          Try again
        </ActionButton>
      </Alert>
    ) : (
      <p role="status" className="text-sm text-muted-foreground">
        Checking maintenance status…
      </p>
    )
  }
  const disabled = !data.canRun || operation.isPending || !!error
  const controls: Controls = {
    disabled,
    storageDisabled: disabled || storageDirty,
    run: operation.mutate,
  }
  return (
    <div className="min-w-0 space-y-7 text-sm tabular-nums [overflow-wrap:anywhere]">
      <StatusStrip
        snapshot={data}
        refreshing={isFetching}
        refresh={refresh}
        busy={operation.isPending}
      />
      {error && (
        <Alert variant="warning">
          <AlertDescription>
            Showing the last successful check. {error.message} Refresh before
            running maintenance.
          </AlertDescription>
        </Alert>
      )}
      {!data.canRun && (
        <Alert role="status">
          <AlertDescription>
            Read only. Only administrators can run scans and maintenance
            repairs.
          </AlertDescription>
        </Alert>
      )}
      {storageDirty && (
        <Alert variant="warning" role="status">
          <AlertDescription>
            Save or discard your Storage changes before scanning or repairing
            storage.
          </AlertDescription>
        </Alert>
      )}
      <Findings
        key={data.lastScan?.scanId}
        snapshot={data}
        controls={controls}
        scanning={operation.isPending && operation.variables === 'scan'}
        scan={() => operation.mutate('scan')}
      />
      <Queues snapshot={data} controls={controls} />
      <Systems systems={data.systems} controls={controls} />
      <Hygiene hygiene={data.hygiene} controls={controls} />
      {can('audit.read') && (
        <ActionButton asChild>
          <Link href="/dashboard/audit?category=settings&q=maintenance">
            Past maintenance in the audit log
          </Link>
        </ActionButton>
      )}
    </div>
  )
}

function Findings({
  snapshot,
  controls,
  scan,
  scanning,
}: {
  snapshot: MaintenanceSnapshot
  controls: Controls
  scan: () => void
  scanning: boolean
}) {
  const [review, setReview] = useState<ReviewKind | null>(null)
  const report = snapshot.lastScan
  const targetChanged =
    report &&
    (report.provider !== snapshot.storageProvider ||
      report.targetSummary !== snapshot.storageTargetSummary ||
      snapshot.systems.disk.orphansBytes === null)
  const blocked = targetChanged
    ? 'Storage settings changed. Scan the current target before cleanup.'
    : report?.truncated
      ? 'Scan truncated. Bulk deletion and record removal are disabled.'
      : report && Date.parse(report.expiresAt) <= Date.parse(snapshot.checkedAt)
        ? 'Scan expired. Scan storage again before deleting objects or removing records.'
        : null
  const actions = {
    ...controls,
    cleanupDisabled:
      !!targetChanged || !!report?.suspectedUnmount || controls.storageDisabled,
    review: setReview,
  }
  return (
    <>
      {snapshot.attention.length > 0 && (
        <Attention items={snapshot.attention} actions={actions} />
      )}
      <Storage
        snapshot={snapshot}
        scan={scan}
        scanning={scanning}
        blocked={blocked}
        actions={actions}
      />
      {review && report && (
        <StorageReview
          kind={review}
          report={report}
          blocked={blocked}
          controls={controls}
          close={() => setReview(null)}
        />
      )}
    </>
  )
}
