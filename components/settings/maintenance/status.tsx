import { ChevronDown, RefreshCw } from 'lucide-react'

import { CardTitle } from '@/components/ui/card'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

import { copyText } from '@/lib/client/clipboard'
import { apiRequest } from '@/lib/client/request'
import type {
  AttentionItem,
  MaintenanceSnapshot,
} from '@/lib/maintenance/types'
import { cn } from '@/lib/utils'

import { toastError } from '@/hooks/toast-error'
import { toast } from '@/hooks/use-toast'

import { ActionButton, Dot, TaskButton } from './shared'
import { CleanUploads, ReviewObjects, type StorageActions } from './storage'

const diagnostics = '/api/settings/maintenance/diagnostics'

async function copyDiagnostics() {
  const report = await apiRequest(diagnostics).catch(() => null)
  if (report && (await copyText(JSON.stringify(report, null, 2))))
    toast({ title: 'Diagnostics copied' })
  else toastError('Couldn’t copy diagnostics', 'Try Download JSON instead.')
}

function summarizeStatus(snapshot: MaintenanceSnapshot): {
  severity: 'ok' | 'warning' | 'error'
  headline: string
} {
  const {
    attention,
    systems: { checks },
  } = snapshot
  const errors = checks.filter((check) => check.status === 'error').length
  if (attention.length) {
    const critical =
      errors > 0 || attention.some((item) => item.severity === 'error')
    return {
      severity: critical ? 'error' : 'warning',
      headline:
        attention.length === 1
          ? '1 issue needs attention'
          : `${attention.length} issues need attention`,
    }
  }
  if (errors)
    return {
      severity: 'error',
      headline: `${errors} ${errors === 1 ? 'system check' : 'system checks'} failing`,
    }
  const warnings = checks.filter((check) => check.status === 'warning').length
  if (warnings)
    return {
      severity: 'warning',
      headline: `${warnings} ${warnings === 1 ? 'system check warning' : 'system check warnings'}`,
    }
  return { severity: 'ok', headline: 'Everything looks healthy' }
}

export function StatusStrip({
  snapshot,
  refreshing,
  busy,
  refresh,
}: {
  snapshot: MaintenanceSnapshot
  refreshing: boolean
  busy: boolean
  refresh: () => void
}) {
  const { severity, headline } = summarizeStatus(snapshot)
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <p className="flex items-center gap-2 font-semibold">
          <Dot status={severity} />
          {headline}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          Checked{' '}
          <time dateTime={snapshot.checkedAt}>
            {new Date(snapshot.checkedAt).toLocaleTimeString()}
          </time>
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <ActionButton disabled={busy || refreshing} onClick={refresh}>
          <RefreshCw className={cn(refreshing && 'animate-spin')} />
          Refresh
        </ActionButton>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <ActionButton>
              Diagnostics
              <ChevronDown />
            </ActionButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem className="min-h-11 sm:min-h-8" asChild>
              <a href={`${diagnostics}?download=1`} download>
                Download JSON
              </a>
            </DropdownMenuItem>
            <DropdownMenuItem
              className="min-h-11 sm:min-h-8"
              onSelect={() => void copyDiagnostics()}
            >
              Copy diagnostics
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  )
}

function NextStep({
  item,
  actions,
}: {
  item: AttentionItem
  actions: StorageActions
}) {
  switch (item.quickAction) {
    case 'review-orphans':
      return <ReviewObjects actions={actions} kind="orphans" />
    case 'review-missing':
      return <ReviewObjects actions={actions} kind="missing" />
    case 'clean-temp':
      return <CleanUploads actions={actions} />
    case 'recalculate-quotas':
    case 'retry-video-frames':
    case 'probe-storage':
      return <TaskButton controls={actions} task={item.quickAction} />
  }
  return (
    <ActionButton asChild>
      <a
        href={`#${item.id === 'blocked-deletions' ? 'blocked-deletions' : item.target}`}
      >
        {item.actionLabel}
      </a>
    </ActionButton>
  )
}

export function Attention({
  items,
  actions,
}: {
  items: AttentionItem[]
  actions: StorageActions
}) {
  return (
    <section id="attention" className="scroll-mt-28">
      <CardTitle>Needs attention</CardTitle>
      <ul className="mt-2 divide-y border-y">
        {items.map((item) => (
          <li
            key={item.id}
            className="flex items-center justify-between gap-3 py-3"
          >
            <div className="min-w-0">
              <p className="flex items-baseline gap-2 font-medium">
                <Dot status={item.severity} />
                <span>
                  <span className="sr-only">{item.severity}: </span>
                  {item.title}
                </span>
              </p>
              <p className="ml-4 mt-0.5 text-pretty text-xs leading-5 text-muted-foreground">
                {item.detail}
              </p>
            </div>
            <NextStep item={item} actions={actions} />
          </li>
        ))}
      </ul>
    </section>
  )
}
