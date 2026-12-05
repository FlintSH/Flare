'use client'

import { Fragment, useEffect, useState } from 'react'

import {
  Activity,
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Search,
  Shield,
  XCircle,
} from 'lucide-react'
import { useSession } from 'next-auth/react'

import { PageHeader, pagePanelClassName } from '@/components/layout/page-header'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'

import type { AuditQuery } from '@/lib/audit/query'
import {
  AUDIT_OUTCOMES,
  type AuditEventView,
  type AuditOutcome,
  type AuditPage,
} from '@/lib/audit/types'
import { RefusedRequest, apiRequest } from '@/lib/client/request'
import { hasPermission } from '@/lib/permissions/catalog'
import { cn } from '@/lib/utils'

import { SessionScoped } from '@/hooks/use-account-query'

type Filters = {
  q: string
  category: string
  action: string
  outcome: string
  range: string
  from: string
  to: string
  actorId: string
  targetId: string
  requestId: string
}
const emptyFilters: Filters = {
  q: '',
  category: '',
  action: '',
  outcome: '',
  range: 'all',
  from: '',
  to: '',
  actorId: '',
  targetId: '',
  requestId: '',
}

/** UI shortcuts use the same exact filters as the audit form and API. */
const INVESTIGATIONS = [
  { label: 'All activity', category: '', action: '', outcome: '' },
  { label: 'Failed activity', category: '', action: '', outcome: 'failure' },
  {
    label: 'Sign-ins',
    category: 'authentication',
    action: 'auth.login',
    outcome: '',
  },
  { label: 'Account changes', category: 'accounts', action: '', outcome: '' },
  { label: 'Requests', category: 'requests', action: '', outcome: '' },
] as const

const OUTCOME_LABELS: Record<AuditOutcome, string> = {
  success: 'Success',
  failure: 'Failure',
  denied: 'Denied',
}

const ACRONYMS = new Set([
  'api',
  'csv',
  'http',
  'id',
  'mcp',
  'oidc',
  'ocr',
  'sso',
  'url',
])
const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head'])

/** "http.get" -> "HTTP GET", "file_tag.createMany" -> "File tag create many". */
function describeAction(action: string) {
  const words = action
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .split(/[._\s]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase())
  return words
    .map((word, index) => {
      if (
        ACRONYMS.has(word) ||
        (words[index - 1] === 'http' && HTTP_METHODS.has(word))
      )
        return word.toUpperCase()
      return index === 0 ? word[0].toUpperCase() + word.slice(1) : word
    })
    .join(' ')
}

/**
 * Lets request paths and member paths wrap after a slash instead of
 * mid-word ("/api/customization/" then "preferences", never a lone "s").
 * <wbr> adds no characters, so copied text stays the same.
 */
function wrapAfterSlashes(text: string) {
  return text.split('/').map((part, index, parts) => (
    <Fragment key={index}>
      {part}
      {index < parts.length - 1 && '/'}
      {index > 0 && index < parts.length - 1 && <wbr />}
    </Fragment>
  ))
}

function FilterSelect({
  label,
  value,
  onChange,
  children,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  children: React.ReactNode
}) {
  const id = `audit-${label.toLowerCase().replaceAll(' ', '-')}`
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <NativeSelect
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {children}
      </NativeSelect>
    </div>
  )
}

function EventRow({
  event,
  apply,
}: {
  event: AuditEventView
  apply: (field: 'actorId' | 'targetId' | 'requestId', value: string) => void
}) {
  const request = event.category === 'requests'
  const actor =
    event.actorName ?? (event.actorId ? 'Deleted account' : 'System')
  return (
    <details className="group border-b last:border-0">
      <summary
        data-flare-control
        className={cn(
          'grid cursor-pointer list-none grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 px-5 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-6 md:items-center',
          request
            ? 'py-2.5 lg:grid-cols-[minmax(0,1fr)_minmax(0,9rem)_minmax(0,11rem)_6rem] lg:gap-x-4'
            : 'py-3 md:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)_minmax(0,1.2fr)_6rem] md:gap-3 md:py-4'
        )}
      >
        {request ? (
          <RequestSummary event={event} actor={actor} />
        ) : (
          <EventSummary event={event} actor={actor} />
        )}
      </summary>
      <EventDetails event={event} apply={apply} />
    </details>
  )
}

/**
 * Events are fetched in the browser after mount, so their times never render
 * on the server.
 */
function EventTime({
  value,
  className,
}: {
  value: string
  className?: string
}) {
  return (
    <time className={className} dateTime={value}>
      {/* react-doctor-disable-next-line react-doctor/no-locale-format-in-render -- events are fetched in the browser, so this never renders on the server */}
      {new Date(value).toLocaleString()}
    </time>
  )
}

function OutcomeIcon({ outcome }: { outcome: AuditOutcome }) {
  const Icon =
    outcome === 'denied'
      ? Shield
      : outcome === 'failure'
        ? XCircle
        : CheckCircle2
  return <Icon className="h-4 w-4" aria-hidden="true" />
}

function OutcomeCell({
  outcome,
  request,
}: {
  outcome: AuditOutcome
  request: boolean
}) {
  return (
    <div
      className={cn(
        'col-start-2 row-start-1 flex items-center justify-end gap-2',
        request
          ? 'lg:col-start-4'
          : 'md:col-start-auto md:row-start-auto md:gap-3'
      )}
    >
      {outcome === 'success' ? (
        <span className="sr-only">{OUTCOME_LABELS.success}</span>
      ) : (
        <Badge variant={outcome === 'denied' ? 'warning' : 'danger'}>
          {OUTCOME_LABELS[outcome]}
        </Badge>
      )}
      <ChevronDown
        className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none"
        aria-hidden="true"
      />
    </div>
  )
}

function RequestSummary({
  event,
  actor,
}: {
  event: AuditEventView
  actor: string
}) {
  return (
    <>
      {/* HTTP polling is operational context: one compact desktop
          line, with actor and time together on phones. Full request
          context and exact IDs remain in the expandable details. */}
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="shrink-0 font-mono text-xs font-semibold text-muted-foreground">
          {event.method ?? describeAction(event.action)}
        </span>
        <span
          className="min-w-0 break-words font-mono text-xs [overflow-wrap:anywhere] lg:truncate"
          title={event.route ?? event.targetName ?? undefined}
        >
          {wrapAfterSlashes(
            event.route ??
              event.targetName ??
              event.targetType ??
              'Instance activity'
          )}
        </span>
      </div>
      <div className="col-start-1 row-start-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground lg:contents">
        <span
          className="max-w-full truncate lg:col-start-2 lg:row-start-1"
          title={actor}
        >
          {actor}
        </span>
        <EventTime
          className="whitespace-nowrap lg:col-start-3 lg:row-start-1"
          value={event.createdAt}
        />
      </div>
      <OutcomeCell outcome={event.outcome} request />
    </>
  )
}

function EventSummary({
  event,
  actor,
}: {
  event: AuditEventView
  actor: string
}) {
  return (
    <>
      <div className="flex min-w-0 items-start gap-3">
        <div
          className={cn(
            'mt-0.5 rounded-full p-2',
            event.outcome === 'success'
              ? 'bg-muted text-muted-foreground'
              : event.outcome === 'denied'
                ? 'bg-warning/10 text-warning'
                : 'bg-danger/10 text-danger'
          )}
        >
          <OutcomeIcon outcome={event.outcome} />
        </div>
        <div className="min-w-0">
          <p className="break-words text-sm font-medium">
            {describeAction(event.action)}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            <EventTime value={event.createdAt} />
          </p>
        </div>
      </div>
      <div className="col-span-2 col-start-1 min-w-0 pl-11 md:col-span-1 md:col-start-auto md:pl-0">
        <p className="break-words text-xs md:text-sm">
          <span className="font-medium">{actor}</span>
          <span className="text-muted-foreground md:hidden"> · </span>
          <span className="capitalize text-muted-foreground md:mt-1 md:block md:text-xs">
            {event.category}
          </span>
        </p>
      </div>
      <div className="col-span-2 col-start-1 min-w-0 pl-11 md:col-span-1 md:col-start-auto md:pl-0">
        <p className="break-words text-xs md:text-sm">
          {wrapAfterSlashes(
            event.targetName ??
              event.targetType ??
              event.route ??
              'Instance activity'
          )}
          {event.targetName && (
            <>
              <span className="text-muted-foreground md:hidden"> · </span>
              <span className="capitalize text-muted-foreground md:mt-1 md:block md:text-xs">
                {event.targetType}
              </span>
            </>
          )}
        </p>
      </div>
      <OutcomeCell outcome={event.outcome} request={false} />
    </>
  )
}

function EventDetails({
  event,
  apply,
}: {
  event: AuditEventView
  apply: (field: 'actorId' | 'targetId' | 'requestId', value: string) => void
}) {
  return (
    <div className="space-y-4 border-t bg-muted/20 px-6 py-5">
      <dl className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
        <div>
          <dt className="text-xs text-muted-foreground">Outcome</dt>
          <dd className="mt-1 text-xs">{OUTCOME_LABELS[event.outcome]}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Event</dt>
          <dd className="mt-1 break-all font-mono text-xs">{event.action}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Timestamp (UTC)</dt>
          <dd className="mt-1 text-xs">
            {new Date(event.createdAt).toISOString()}
          </dd>
        </div>
        {event.route && (
          <div>
            <dt className="text-xs text-muted-foreground">Request</dt>
            <dd className="mt-1 break-words font-mono text-xs">
              {event.method} {wrapAfterSlashes(event.route)}
              {event.status ? ` · ${event.status}` : ''}
            </dd>
          </div>
        )}
        {(
          [
            ['actorId', 'Actor ID'],
            ['targetId', 'Target ID'],
            ['requestId', 'Request ID'],
          ] as const
        ).map(
          ([field, label]) =>
            event[field] && (
              <div key={field}>
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd>
                  <button
                    data-flare-control
                    type="button"
                    className="mt-1 break-all text-left font-mono text-xs text-primary underline underline-offset-4"
                    onClick={() => apply(field, event[field]!)}
                    title={`Filter by ${label.toLowerCase()}`}
                  >
                    {event[field]}
                  </button>
                </dd>
              </div>
            )
        )}
      </dl>
      {Object.keys(event.details).length > 0 && (
        <div>
          <p className="mb-2 text-xs font-medium text-muted-foreground">
            Recorded details
          </p>
          <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg border bg-background p-3 text-xs leading-relaxed">
            {JSON.stringify(event.details, null, 2)}
          </pre>
        </div>
      )}
    </div>
  )
}

export function AuditLog() {
  const { data: session } = useSession()
  return (
    <SessionScoped>
      {() =>
        hasPermission(session?.user, 'audit.read') ? <AccountAuditLog /> : null
      }
    </SessionScoped>
  )
}

function AccountAuditLog() {
  const [draft, setDraft] = useState<Filters>(emptyFilters)
  const [active, setActive] = useState<Filters>(emptyFilters)
  const [page, setPage] = useState(1)
  const [refresh, setRefresh] = useState(0)
  const [result, setResult] = useState<AuditPage | null>(null)
  // The request the shown result and error answer; a different one is still
  // loading.
  const [settled, setSettled] = useState<{
    active: Filters
    page: number
    refresh: number
    error: string | null
  } | null>(null)
  const loading =
    settled?.active !== active ||
    settled.page !== page ||
    settled.refresh !== refresh
  const error = loading ? null : settled.error

  useEffect(() => {
    const controller = new AbortController()
    void loadAudit(active, page, controller.signal).then((outcome) => {
      if (controller.signal.aborted) return
      if (outcome.ok) setResult(outcome.page)
      else if (outcome.refused) setResult(null)
      setSettled({
        active,
        page,
        refresh,
        error: outcome.ok ? null : outcome.message,
      })
    })
    return () => controller.abort()
  }, [active, page, refresh])

  function update(field: keyof Filters, value: string) {
    setDraft((previous) => ({ ...previous, [field]: value }))
  }
  function applyFilters(next: Filters) {
    setDraft(next)
    setActive(next)
    setPage(1)
  }
  function apply(field: 'actorId' | 'targetId' | 'requestId', value: string) {
    applyFilters({ ...active, [field]: value })
  }
  const reload = () => setRefresh((value) => value + 1)

  return (
    <div className="container space-y-7">
      <PageHeader
        eyebrow="Your instance"
        title="Audit log"
        description={
          <>
            Trace file activity, sign-ins, account changes, and background
            processing across your instance.
            {/* Balanced: the header's pretty wrapping (inherited) still
                left a three-word last line. */}
            <span className="mt-2 block text-balance text-xs leading-relaxed">
              Includes private filenames and historical account names. Events
              are retained after account or file deletion. History begins when
              audit logging was installed.
            </span>
          </>
        }
        actions={
          <Button variant="outline" onClick={reload} disabled={loading}>
            <RefreshCw
              className={cn('h-4 w-4', loading && 'animate-spin')}
              aria-hidden="true"
            />
            Refresh
          </Button>
        }
      />
      <FilterForm
        draft={draft}
        active={active}
        result={result}
        loading={loading}
        update={update}
        onApply={applyFilters}
      />

      {error && <AuditError error={error} onRetry={reload} />}
      <ActivitySection
        result={result}
        loading={loading}
        error={error}
        active={active}
        page={page}
        apply={apply}
        onPage={setPage}
      />
    </div>
  )
}

type AuditOutcomeResult =
  | { ok: true; page: AuditPage }
  | { ok: false; refused: boolean; message: string }

/** The audit API query for the applied filters. */
function auditQuery(active: Filters, page: number) {
  const query = new URLSearchParams({ page: String(page), limit: '50' })
  for (const field of [
    'q',
    'category',
    'action',
    'outcome',
    'actorId',
    'targetId',
    'requestId',
  ] as const satisfies readonly (keyof AuditQuery & keyof Filters)[])
    if (active[field].trim()) query.set(field, active[field].trim())
  if (active.range !== 'all' && active.range !== 'custom')
    query.set(
      'from',
      new Date(Date.now() - Number(active.range) * 86400000).toISOString()
    )
  if (active.range === 'custom') {
    if (active.from) query.set('from', new Date(active.from).toISOString())
    if (active.to) query.set('to', new Date(active.to).toISOString())
  }
  return query
}

/** One page of events. It never rejects; a refusal says whether to drop the shown page. */
async function loadAudit(
  active: Filters,
  page: number,
  signal: AbortSignal
): Promise<AuditOutcomeResult> {
  try {
    const query = auditQuery(active, page)
    const events = await apiRequest<AuditPage>(`/api/audit?${query}`, {
      signal,
      fallback: 'Unable to load audit events',
    })
    return { ok: true, page: events }
  } catch (cause) {
    return {
      ok: false,
      refused:
        cause instanceof RefusedRequest && [401, 403].includes(cause.status),
      message:
        cause instanceof Error ? cause.message : 'Unable to load audit events',
    }
  }
}

function matchesPreset(
  active: Filters,
  preset: (typeof INVESTIGATIONS)[number]
) {
  return (
    active.category === preset.category &&
    active.action === preset.action &&
    active.outcome === preset.outcome
  )
}

/** The choices the API offers, plus the current one so it stays selectable. */
function choices(values: string[] | undefined, current: string) {
  return [...new Set([...(values ?? []), current].filter(Boolean))].sort()
}

function describeCriteria(active: Filters) {
  return [
    active.q && `Search: ${active.q}`,
    active.category && `Category: ${active.category}`,
    active.action && `Action: ${describeAction(active.action)}`,
    active.outcome &&
      `Outcome: ${OUTCOME_LABELS[active.outcome as AuditOutcome]}`,
    active.range === 'custom'
      ? `Time: ${active.from.replace('T', ' ') || 'any start'} to ${active.to.replace('T', ' ') || 'any end'}`
      : active.range !== 'all' &&
        `Time: last ${active.range} ${active.range === '1' ? 'day' : 'days'}`,
    active.actorId && `Actor ID: ${active.actorId}`,
    active.targetId && `Target ID: ${active.targetId}`,
    active.requestId && `Request ID: ${active.requestId}`,
  ].filter(Boolean)
}

function countActive(active: Filters) {
  return Object.entries(active).filter(
    ([key, value]) =>
      value &&
      !['from', 'to'].includes(key) &&
      !(key === 'range' && value === 'all')
  ).length
}

function FilterForm({
  draft,
  active,
  result,
  loading,
  update,
  onApply,
}: {
  draft: Filters
  active: Filters
  result: AuditPage | null
  loading: boolean
  update: (field: keyof Filters, value: string) => void
  onApply: (next: Filters) => void
}) {
  const pendingFilters = JSON.stringify(draft) !== JSON.stringify(active)
  const categories = choices(result?.filters.categories, draft.category)
  const actions = choices(result?.filters.actions, draft.action)
  const activeCount = countActive(active)
  return (
    <form
      className={cn(pagePanelClassName, 'space-y-4')}
      onSubmit={(event) => {
        event.preventDefault()
        onApply({ ...draft })
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold">Filter activity</h2>
        {activeCount > 0 && (
          <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
            {activeCount} active
          </span>
        )}
      </div>
      <div className="space-y-2">
        <div
          role="group"
          aria-label="Investigation presets"
          className="flex flex-wrap gap-2"
        >
          {INVESTIGATIONS.map((preset) => (
            <Button
              key={preset.label}
              type="button"
              variant={matchesPreset(active, preset) ? 'secondary' : 'outline'}
              aria-pressed={matchesPreset(active, preset)}
              disabled={loading}
              onClick={() =>
                onApply({
                  ...draft,
                  category: preset.category,
                  action: preset.action,
                  outcome: preset.outcome,
                })
              }
              className="rounded-lg"
            >
              {preset.label}
            </Button>
          ))}
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Presets apply immediately and keep your search, time range, and exact
          IDs. Failed activity shows failures; choose Denied under Outcome to
          investigate access refusals.
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="space-y-2 sm:col-span-2">
          <Label htmlFor="audit-search">Search activity</Label>
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              id="audit-search"
              className="pl-9"
              placeholder="File, person, action, or ID…"
              value={draft.q}
              maxLength={200}
              onChange={(event) => update('q', event.target.value)}
            />
          </div>
        </div>
        <FilterSelect
          label="Category"
          value={draft.category}
          onChange={(value) => update('category', value)}
        >
          <option value="">All categories</option>
          {categories.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </FilterSelect>
        <FilterSelect
          label="Outcome"
          value={draft.outcome}
          onChange={(value) => update('outcome', value)}
        >
          <option value="">All outcomes</option>
          {AUDIT_OUTCOMES.map((outcome) => (
            <option key={outcome} value={outcome}>
              {OUTCOME_LABELS[outcome]}
            </option>
          ))}
        </FilterSelect>
        <FilterSelect
          label="Action"
          value={draft.action}
          onChange={(value) => update('action', value)}
        >
          <option value="">All actions</option>
          {actions.map((value) => (
            <option key={value} value={value}>
              {describeAction(value)}
            </option>
          ))}
        </FilterSelect>
        <FilterSelect
          label="Time range"
          value={draft.range}
          onChange={(value) => update('range', value)}
        >
          <option value="all">All time</option>
          <option value="1">Last 24 hours</option>
          <option value="7">Last 7 days</option>
          <option value="30">Last 30 days</option>
          <option value="custom">Custom range</option>
        </FilterSelect>
        {draft.range === 'custom' &&
          (['from', 'to'] as const).map((field) => (
            <div className="space-y-2" key={field}>
              <Label htmlFor={`audit-${field}`}>
                {field === 'from' ? 'From' : 'To'} (local time)
              </Label>
              <Input
                id={`audit-${field}`}
                type="datetime-local"
                value={draft[field]}
                onChange={(event) => update(field, event.target.value)}
              />
            </div>
          ))}
      </div>
      <details
        open={
          Boolean(draft.actorId || draft.targetId || draft.requestId) ||
          undefined
        }
      >
        <summary
          data-flare-control
          className="w-fit cursor-pointer rounded-sm text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          Filter by actor, target, or request ID
        </summary>
        <div className="mt-4 grid gap-4 sm:grid-cols-3">
          {(
            [
              ['actorId', 'Actor ID'],
              ['targetId', 'Target ID'],
              ['requestId', 'Request ID'],
            ] as const
          ).map(([field, label]) => (
            <div className="space-y-2" key={field}>
              <Label htmlFor={`filter-${field}`}>{label}</Label>
              <Input
                id={`filter-${field}`}
                value={draft[field]}
                maxLength={200}
                onChange={(event) => update(field, event.target.value)}
                placeholder="Exact ID"
              />
            </div>
          ))}
        </div>
      </details>
      {pendingFilters && (
        <p role="status" className="text-xs text-warning">
          Filter edits are not applied yet. Choose Apply filters or an
          investigation preset to update the activity below.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={loading}>
          Apply filters
        </Button>
        <Button
          type="button"
          variant="ghost"
          onClick={() => onApply(emptyFilters)}
        >
          Clear filters
        </Button>
      </div>
    </form>
  )
}

function AuditError({
  error,
  onRetry,
}: {
  error: string
  onRetry: () => void
}) {
  return (
    <Alert variant="destructive">
      <AlertCircle aria-hidden="true" />
      <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
        <span>{error}</span>
        <Button variant="outline" size="sm" onClick={onRetry}>
          Try again
        </Button>
      </AlertDescription>
    </Alert>
  )
}

function ActivitySection({
  result,
  loading,
  error,
  active,
  page,
  apply,
  onPage,
}: {
  result: AuditPage | null
  loading: boolean
  error: string | null
  active: Filters
  page: number
  apply: (field: 'actorId' | 'targetId' | 'requestId', value: string) => void
  onPage: (page: number) => void
}) {
  const activeCriteria = describeCriteria(active)
  return (
    <section
      className="overflow-hidden rounded-2xl border border-border/60 bg-panel shadow-sm"
      aria-label="Audit events"
      aria-busy={loading}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-6 py-4">
        <h2 className="text-base font-semibold">Activity</h2>
        <p className="text-xs text-muted-foreground" role="status">
          {loading
            ? 'Loading activity…'
            : error
              ? 'Activity unavailable'
              : `${(result?.total ?? 0).toLocaleString()} matching events · newest first`}
        </p>
      </div>
      {activeCriteria.length > 0 && (
        <ul
          aria-label="Applied filters"
          className="flex flex-wrap gap-2 border-b px-6 py-3 text-xs text-muted-foreground"
        >
          {activeCriteria.map((criterion) => (
            <li
              key={String(criterion)}
              className="max-w-full break-words rounded-md bg-muted px-2 py-1 [overflow-wrap:anywhere]"
            >
              {criterion}
            </li>
          ))}
        </ul>
      )}
      {!error &&
        result?.events.map((event) => (
          <EventRow key={event.id} event={event} apply={apply} />
        ))}
      {!loading && !error && result?.events.length === 0 && (
        <div className="px-5 py-14 text-center">
          <Activity
            className="mx-auto mb-3 h-8 w-8 text-muted-foreground"
            aria-hidden="true"
          />
          <p className="font-medium">No activity matches these filters</p>
          <p className="mt-2 text-sm text-muted-foreground">
            Try a wider time range or clear the filters.
          </p>
        </div>
      )}
      {!error && result && result.total > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
          <p className="text-xs text-muted-foreground">
            Page {result.page} of {result.pages} · up to {result.limit} events
            per page
          </p>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={loading || page <= 1}
              onClick={() => onPage(page - 1)}
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              Previous
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={loading || page >= result.pages || page >= 100000}
              onClick={() => onPage(page + 1)}
            >
              Next
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
        </div>
      )}
    </section>
  )
}
