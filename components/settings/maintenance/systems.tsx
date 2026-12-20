import { CardTitle } from '@/components/ui/card'

import type {
  MaintenanceSnapshot,
  RuntimeInfo,
  StorageProbeResult,
  SystemCheck,
} from '@/lib/maintenance/types'
import { formatBytes } from '@/lib/utils'

import { duration, timestamp } from './format'
import { ActionButton, type Controls, Disclosure, Dot } from './shared'

type SystemData = MaintenanceSnapshot['systems']

function Probe({ probe }: { probe: StorageProbeResult }) {
  const ms = (value: number | null) => (value === null ? '—' : `${value} ms`)
  return (
    <p className="mt-1 text-xs leading-5 text-muted-foreground">
      Write {ms(probe.writeMs)} · Read {ms(probe.readMs)} · Delete{' '}
      {ms(probe.deleteMs)}
      <span className="block">Tested {timestamp(probe.checkedAt)}</span>
    </p>
  )
}

function Database({ database }: { database: SystemData['database'] }) {
  return (
    <div className="space-y-2 pb-3 text-xs">
      <p>
        Version {database.version ?? 'unknown'} ·{' '}
        {database.latencyMs === null
          ? 'Latency unknown'
          : `${database.latencyMs} ms`}{' '}
        ·{' '}
        {database.sizeBytes === null
          ? 'Size unknown'
          : formatBytes(database.sizeBytes)}
      </p>
      {database.largestTables.length > 0 && (
        <>
          <h4 className="font-medium">Largest tables</h4>
          <dl className="space-y-1">
            {database.largestTables.map((table) => (
              <div key={table.name} className="flex justify-between gap-3">
                <dt className="font-mono text-xs">{table.name}</dt>
                <dd>{formatBytes(table.totalBytes)}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
    </div>
  )
}

function Runtime({ runtime }: { runtime: RuntimeInfo }) {
  const rows = [
    [
      'Flare',
      [runtime.flareVersion, runtime.commit].filter(Boolean).join(' · '),
    ],
    [
      runtime.nodeVersion.startsWith('Bun ') ? 'Runtime' : 'Node.js',
      runtime.nodeVersion,
    ],
    ['Uptime', duration(runtime.uptimeSeconds)],
    ['Resident memory (RSS)', formatBytes(runtime.rssBytes)],
    [
      'Heap',
      `${formatBytes(runtime.heapUsedBytes)} used of ${formatBytes(runtime.heapTotalBytes)} allocated`,
    ],
    ['Heap warning threshold', formatBytes(runtime.heapWarningBytes)],
    ['Public origin', runtime.publicOrigin ?? 'Not set'],
    [
      'Audit retention',
      runtime.auditRetentionError ??
        (runtime.auditRetentionDays === null
          ? 'Keep indefinitely'
          : `${runtime.auditRetentionDays} days`),
    ],
  ]
  return (
    <Disclosure label="Runtime">
      <dl className="space-y-2 text-xs">
        {rows.map(([name, value]) => (
          <div key={name} className="flex justify-between gap-4">
            <dt className="text-muted-foreground">{name}</dt>
            <dd className="max-w-[65%] text-right">{value}</dd>
          </div>
        ))}
      </dl>
    </Disclosure>
  )
}

function CheckLabel({ check }: { check: SystemCheck }) {
  const status = {
    ok: 'OK',
    warning: 'Warning',
    error: 'Error',
    info: check.id === 'audit-retention' ? 'Info' : 'Off',
  }
  return (
    <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-4 gap-y-1">
      <span className="flex min-w-0 items-baseline gap-3 sm:basis-72 sm:shrink-0">
        <span className="flex w-16 shrink-0 items-center gap-2 text-xs font-medium">
          <Dot status={check.status} />
          {status[check.status]}
        </span>
        <span className="min-w-0 font-medium">{check.label}</span>
      </span>
      <span className="min-w-0 flex-1 basis-40 text-xs font-normal leading-5 text-muted-foreground">
        {check.summary}
        {check.detail && <span className="block">{check.detail}</span>}
      </span>
    </span>
  )
}

export function Systems({
  systems,
  controls,
}: {
  systems: SystemData
  controls: Controls
}) {
  return (
    <section id="systems" className="scroll-mt-28">
      <CardTitle>System checks &amp; runtime</CardTitle>
      <div className="mt-3 divide-y rounded-xl border bg-card px-3 sm:px-4">
        {systems.checks.map((check) =>
          check.id === 'database' ? (
            <Disclosure
              key={check.id}
              className="py-3"
              label={<CheckLabel check={check} />}
            >
              <Database database={systems.database} />
            </Disclosure>
          ) : (
            <div key={check.id} className="py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CheckLabel check={check} />
                {check.id === 'storage' && (
                  <ActionButton
                    disabled={controls.storageDisabled}
                    onClick={() => controls.run({ action: 'probe_storage' })}
                  >
                    Test storage
                  </ActionButton>
                )}
              </div>
              {check.id === 'storage' && systems.lastProbe && (
                <Probe probe={systems.lastProbe} />
              )}
            </div>
          )
        )}
        <Runtime runtime={systems.runtime} />
      </div>
    </section>
  )
}
