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

import { toast } from '@/hooks/use-toast'

import { ActionButton, Dot, SearchLink } from './shared'
import { CleanUploads, type StorageActions } from './storage'

const diagnostics = '/api/settings/maintenance/diagnostics'

async function copyDiagnostics() {
  const report = await apiRequest(diagnostics).catch(() => null)
  if (report && (await copyText(JSON.stringify(report, null, 2))))
    toast({ title: 'Diagnostics copied' })
  else
    toast({
      title: 'Couldn’t copy diagnostics',
      description: 'Try Download JSON instead.',
      variant: 'destructive',
    })
}

function plural(count: number, singular: string, pluralWord: string) {
  return `${count} ${count === 1 ? singular : pluralWord}`
}

function summarizeStatus(snapshot: MaintenanceSnapshot): {
  severity: 'ok' | 'warning' | 'error'
  headline: string
} {
  const count = snapshot.attention.length
  const checkErrors = snapshot.systems.checks.filter(
    (c) => c.status === 'error'
  ).length
  const checkWarnings = snapshot.systems.checks.filter(
    (c) => c.status === 'warning'
  ).length
  const hasAttentionError = snapshot.attention.some(
    (item) => item.severity === 'error'
  )

  const severity =
    hasAttentionError || checkErrors > 0
      ? 'error'
      : count > 0 || checkWarnings > 0
        ? 'warning'
        : 'ok'

  if (count > 0) {
    return {
      severity,
      headline:
        count === 1
          ? '1 issue needs attention'
          : `${count} issues need attention`,
    }
  }
  if (checkErrors > 0) {
    return {
      severity,
      headline: `${plural(checkErrors, 'system check', 'system checks')} failing`,
    }
  }
  if (checkWarnings > 0) {
    return {
      severity,
      headline: `${plural(checkWarnings, 'system check warning', 'system check warnings')}`,
    }
  }
  return { severity, headline: 'Everything looks healthy' }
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
          <RefreshCw
            aria-hidden
            className={cn(refreshing && 'motion-safe:animate-spin')}
          />
          Refresh
        </ActionButton>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <ActionButton>
              Diagnostics
              <ChevronDown aria-hidden />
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
  const { run, disabled, review, storageDisabled } = actions
  switch (item.quickAction) {
    case 'review-orphans':
    case 'review-missing':
      return (
        <ActionButton
          aria-label={`Review ${item.quickAction === 'review-orphans' ? 'orphaned' : 'missing'} objects`}
          onClick={() =>
            review(
              item.quickAction === 'review-orphans' ? 'orphans' : 'missing'
            )
          }
        >
          Review
        </ActionButton>
      )
    case 'clean-temp':
      return <CleanUploads actions={actions} />
    case 'recalculate-quotas':
      return (
        <ActionButton
          disabled={storageDisabled}
          onClick={() => run({ action: 'recalculate_quotas' })}
        >
          Recalculate quotas
        </ActionButton>
      )
    case 'retry-video-frames':
      return (
        <ActionButton
          disabled={disabled}
          onClick={() =>
            run({ action: 'clear_video_frames', mode: 'failed_only' })
          }
        >
          Retry failed videos
        </ActionButton>
      )
    case 'probe-storage':
      return (
        <ActionButton
          disabled={storageDisabled}
          onClick={() => run({ action: 'probe_storage' })}
        >
          Test storage
        </ActionButton>
      )
  }
  if (item.target === 'search-index') return <SearchLink />
  const href =
    item.target === 'email'
      ? '?section=email'
      : `#${item.id === 'blocked-deletions' ? 'blocked-deletions' : item.target}`
  return (
    <ActionButton asChild>
      <a href={href}>{item.actionLabel}</a>
    </ActionButton>
  )
}

const findingDetails: Record<string, string> = {
  'missing-files':
    'Flare found the database records but couldn’t find the files.',
  'blocked-deletions':
    'Check where these files were stored before dismissing jobs.',
  orphans: 'No database record points to these older objects.',
}

export function Attention({
  items,
  actions,
}: {
  items: AttentionItem[]
  actions: StorageActions
}) {
  const ranked = [...items].sort(
    (a, b) => Number(b.severity === 'error') - Number(a.severity === 'error')
  )
  return (
    <section id="attention" className="scroll-mt-28">
      <CardTitle>Needs attention</CardTitle>
      <ul className="mt-2 divide-y border-y">
        {ranked.map((item) => (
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
                {findingDetails[item.id] ?? item.detail}
              </p>
            </div>
            <NextStep item={item} actions={actions} />
          </li>
        ))}
      </ul>
    </section>
  )
}
