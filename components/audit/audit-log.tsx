'use client'

import { Fragment, useEffect, useRef, useState } from 'react'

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
  X,
  XCircle,
} from 'lucide-react'

import { PageHeader, pagePanelClassName } from '@/components/layout/page-header'
import { PersonSearch } from '@/components/roles/person-search'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { cardTitleClassName } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'

import {
  AUDIT_OUTCOMES,
  type AuditEventView,
  type AuditOutcome,
  type AuditPage,
} from '@/lib/audit/types'
import { useSession } from '@/lib/auth/client'
import { RefusedRequest, apiRequest } from '@/lib/client/request'
import { hasPermission } from '@/lib/permissions/catalog'
import { useSearchParams } from '@/lib/router/navigation'
import { cn } from '@/lib/utils'

import { SessionScoped } from '@/hooks/use-account-query'
import { usePermissions } from '@/hooks/use-permissions'

import {
  AUDIT_PATH,
  type Filters,
  auditQuery,
  countActive,
  emptyFilters,
  filtersFromAddress,
  filtersToAddress,
} from './audit-filters'

/** An account the log can be filtered to, and the name to show for it. */
export type AuditPerson = { id: string; name: string }

/** UI shortcuts use the same exact filters as the audit form and API. */
const ALL = { category: '', action: '', outcome: '', via: '', agent: '' }
const INVESTIGATIONS = [
  { label: 'All activity', filters: ALL },
  { label: 'Failed activity', filters: { ...ALL, outcome: 'failure' } },
  {
    label: 'Sign-ins',
    filters: { ...ALL, category: 'authentication', action: 'auth.login' },
  },
  { label: 'Account changes', filters: { ...ALL, category: 'accounts' } },
  { label: 'AI agents', filters: { ...ALL, via: 'mcp' } },
  { label: 'Requests', filters: { ...ALL, category: 'requests' } },
]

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

/** The AI agent behind an event and the MCP tool it used, where there was one. */
function agentOf({ via, details }: AuditEventView) {
  if (via !== 'mcp') return null
  const { agent, tool, ...rest } = details
  return {
    name: typeof agent === 'string' ? agent : null,
    tool: typeof tool === 'string' ? tool : null,
    rest,
  }
}

/** What a click in an event's details filters by. */
type AppliedField = 'actorId' | 'agent' | 'targetId' | 'requestId'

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
  apply: (field: AppliedField, value: string) => void
}) {
  const request = event.category === 'requests'
  const actor =
    event.actorName ?? (event.actorId ? 'Deleted account' : 'System')
  const agent = agentOf(event)
  const through = agent && ` via ${agent.name ?? 'an AI agent'}`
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
          <RequestSummary event={event} actor={`${actor}${through ?? ''}`} />
        ) : (
          <EventSummary event={event} actor={actor} through={through} />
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
          className="whitespace-nowrap tabular-nums lg:col-start-3 lg:row-start-1"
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
  through,
}: {
  event: AuditEventView
  actor: string
  /** The AI agent it was done through, as ` via Claude Code`. */
  through: string | null
}) {
  const target = event.targetType ? describeAction(event.targetType) : null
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
          <p className="break-words text-sm font-semibold">
            {describeAction(event.action)}
          </p>
          <p className="mt-1 text-xs tabular-nums text-muted-foreground">
            <EventTime value={event.createdAt} />
          </p>
        </div>
      </div>
      <div className="col-span-2 col-start-1 min-w-0 pl-11 md:col-span-1 md:col-start-auto md:pl-0">
        <p className="break-words text-xs md:text-sm">
          <span className="font-medium">{actor}</span>
          {through && <span className="text-muted-foreground">{through}</span>}
          <span className="text-muted-foreground md:hidden"> · </span>
          <span className="text-muted-foreground md:mt-1 md:block md:text-xs">
            {describeAction(event.category)}
          </span>
        </p>
      </div>
      <div className="col-span-2 col-start-1 min-w-0 pl-11 md:col-span-1 md:col-start-auto md:pl-0">
        <p className="break-words text-xs md:text-sm">
          {wrapAfterSlashes(
            event.targetName ?? target ?? event.route ?? 'Instance activity'
          )}
          {event.targetName && target && (
            <>
              <span className="text-muted-foreground md:hidden"> · </span>
              <span className="text-muted-foreground md:mt-1 md:block md:text-xs">
                {target}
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
  apply: (field: AppliedField, value: string) => void
}) {
  const agent = agentOf(event)
  const details = agent?.rest ?? event.details
  const ids: [field: AppliedField, label: string, value: string | null][] = [
    ['agent', 'AI agent', agent?.name ?? null],
    ['actorId', 'Actor ID', event.actorId],
    ['targetId', 'Target ID', event.targetId],
    ['requestId', 'Request ID', event.requestId],
  ]
  return (
    <div className="space-y-4 border-t bg-muted/20 px-6 py-5">
      <dl className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
        <div>
          <dt className="text-xs font-semibold text-muted-foreground">
            Outcome
          </dt>
          <dd className="mt-1 text-sm tabular-nums [overflow-wrap:anywhere]">
            {OUTCOME_LABELS[event.outcome]}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-semibold text-muted-foreground">Event</dt>
          <dd className="mt-1 break-all font-mono text-xs">{event.action}</dd>
        </div>
        <div>
          <dt className="text-xs font-semibold text-muted-foreground">
            Timestamp (UTC)
          </dt>
          <dd className="mt-1 text-sm tabular-nums [overflow-wrap:anywhere]">
            {new Date(event.createdAt).toISOString()}
          </dd>
        </div>
        {event.route && (
          <div>
            <dt className="text-xs font-semibold text-muted-foreground">
              Request
            </dt>
            <dd className="mt-1 break-words font-mono text-xs">
              {event.method} {wrapAfterSlashes(event.route)}
              {event.status ? ` · ${event.status}` : ''}
            </dd>
          </div>
        )}
        {agent?.tool && (
          <div>
            <dt className="text-xs font-semibold text-muted-foreground">
              Tool
            </dt>
            <dd className="mt-1 break-all font-mono text-xs">{agent.tool}</dd>
          </div>
        )}
        {ids.map(
          ([field, label, value]) =>
            value && (
              <div key={field}>
                <dt className="text-xs font-semibold text-muted-foreground">
                  {label}
                </dt>
                <dd>
                  <button
                    data-flare-control
                    type="button"
                    className="mt-1 break-all text-left font-mono text-xs text-primary underline underline-offset-4"
                    onClick={() => apply(field, value)}
                    title={`Filter by ${label === 'AI agent' ? label : label.toLowerCase()}`}
                  >
                    {value}
                  </button>
                </dd>
              </div>
            )
        )}
      </dl>
      {Object.keys(details).length > 0 && (
        <div>
          <p className="mb-2 text-xs font-medium text-muted-foreground">
            Details
          </p>
          <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg border bg-background p-3 text-xs leading-relaxed">
            {JSON.stringify(details, null, 2)}
          </pre>
        </div>
      )}
    </div>
  )
}

export function AuditLog({
  initialPerson,
}: {
  /** The account the address's `actorId` names, when the page may name it. */
  initialPerson: AuditPerson | null
}) {
  const { data: session } = useSession()
  return (
    <SessionScoped>
      {() =>
        hasPermission(session?.user, 'audit.read') ? (
          <AccountAuditLog initialPerson={initialPerson} />
        ) : null
      }
    </SessionScoped>
  )
}

function AccountAuditLog({ initialPerson }: Parameters<typeof AuditLog>[0]) {
  // The applied filters live in the address, so a filtered log can be linked
  // to, as "View activity" on the Users page does.
  const params = useSearchParams()
  const asked = filtersFromAddress((name) => params.get(name))
  const address = filtersToAddress(asked).toString()
  const [draft, setDraft] = useState<Filters>(asked)
  const [active, setActive] = useState<Filters>(asked)
  const [page, setPage] = useState(1)
  const [refresh, setRefresh] = useState(0)
  const [result, setResult] = useState<AuditPage | null>(null)
  // Names of the people picked in the form, by account ID.
  const [picked, setPicked] = useState<Record<string, string>>({})
  // An address with other filters, as a link here has, starts the log from
  // them. Whatever else draws the page again (an upload finishing, a file
  // dragged over the window) leaves the form and the page reached alone.
  const [seen, setSeen] = useState(address)
  if (address !== seen) {
    setSeen(address)
    if (address !== filtersToAddress(active).toString()) {
      setDraft(asked)
      setActive(asked)
      setPage(1)
    }
  }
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

  /** The name to show for an account ID: the one picked, or the log's own. */
  const personName = (id: string) =>
    picked[id] ??
    (initialPerson?.id === id ? initialPerson.name : null) ??
    result?.events.find((event) => event.actorId === id && event.actorName)
      ?.actorName ??
    null

  function update(field: keyof Filters, value: string) {
    setDraft((previous) => ({
      ...previous,
      [field]: value,
      // An agent's name narrows the source, so choosing a source drops it.
      ...(field === 'via' && { agent: '' }),
    }))
  }
  function applyFilters(next: Filters) {
    setDraft(next)
    setActive(next)
    setPage(1)
    const query = filtersToAddress(next).toString()
    window.history.replaceState(
      null,
      '',
      query ? `${AUDIT_PATH}?${query}` : AUDIT_PATH
    )
  }
  function apply(field: AppliedField, value: string) {
    applyFilters({
      ...active,
      [field]: value,
      ...(field === 'agent' && { via: 'mcp' }),
    })
  }
  const reload = () => setRefresh((value) => value + 1)

  return (
    <div className="container space-y-7">
      <PageHeader
        title="Audit log"
        description="Includes private filenames and past account names. History starts when logging was installed and survives file and account deletion."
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
        personName={personName}
        onPersonPicked={(person) =>
          setPicked((previous) => ({ ...previous, [person.id]: person.name }))
        }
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
        personName={personName}
      />
    </div>
  )
}

type AuditOutcomeResult =
  | { ok: true; page: AuditPage }
  | { ok: false; refused: boolean; message: string }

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
      fallback: 'Couldn’t load audit events.',
    })
    return { ok: true, page: events }
  } catch (cause) {
    return {
      ok: false,
      refused:
        cause instanceof RefusedRequest && [401, 403].includes(cause.status),
      message:
        cause instanceof Error ? cause.message : 'Couldn’t load audit events.',
    }
  }
}

function matchesPreset(active: Filters, preset: typeof ALL) {
  return (
    active.category === preset.category &&
    active.action === preset.action &&
    active.outcome === preset.outcome &&
    active.via === preset.via
  )
}

/** The choices the API offers, plus the current one so it stays selectable. */
function choices(values: string[] | undefined, current: string) {
  return [...new Set([...(values ?? []), current].filter(Boolean))].sort()
}

function describeCriteria(
  active: Filters,
  personName: (id: string) => string | null
) {
  const person = active.actorId && personName(active.actorId)
  return [
    active.q && `Search: ${active.q}`,
    active.category && `Category: ${active.category}`,
    active.action && `Action: ${describeAction(active.action)}`,
    active.outcome &&
      `Outcome: ${OUTCOME_LABELS[active.outcome as AuditOutcome]}`,
    active.agent
      ? `AI agent: ${active.agent}`
      : active.via && 'Source: AI agents',
    active.range === 'custom'
      ? `Time: ${active.from.replace('T', ' ') || 'any start'} to ${active.to.replace('T', ' ') || 'any end'}`
      : active.range !== 'all' &&
        `Time: last ${active.range} ${active.range === '1' ? 'day' : 'days'}`,
    active.actorId &&
      (person ? `Person: ${person}` : `Actor ID: ${active.actorId}`),
    active.targetId && `Target ID: ${active.targetId}`,
    active.requestId && `Request ID: ${active.requestId}`,
  ].filter(Boolean)
}

function AdvancedFilters({
  draft,
  result,
  update,
  personName,
  onPersonPicked,
}: {
  draft: Filters
  result: AuditPage | null
  update: (field: keyof Filters, value: string) => void
  personName: (id: string) => string | null
  onPersonPicked: (person: AuditPerson) => void
}) {
  const { can } = usePermissions()
  // Finding a person by name lists accounts, which needs its own permission.
  // Without it the exact ID field stays, as before.
  const canFindPeople = can('users.read')
  const idFilters = [
    ...(canFindPeople ? [] : ([['actorId', 'Actor ID']] as const)),
    ['targetId', 'Target ID'],
    ['requestId', 'Request ID'],
  ] as const
  const categories = choices(result?.filters.categories, draft.category)
  const actions = choices(result?.filters.actions, draft.action)
  return (
    <>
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
      {canFindPeople && (
        <PersonFilter
          id={draft.actorId}
          name={draft.actorId ? personName(draft.actorId) : null}
          onChange={(person) => {
            if (person?.name) onPersonPicked({ ...person, name: person.name })
            update('actorId', person?.id ?? '')
          }}
        />
      )}
      <FilterSelect
        label="Source"
        value={draft.via}
        onChange={(value) => update('via', value)}
      >
        <option value="">All sources</option>
        <option value="mcp">AI agents</option>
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
      <details
        className="col-span-full"
        open={idFilters.some(([field]) => draft[field]) || undefined}
      >
        <summary
          data-flare-control
          className="w-fit cursor-pointer rounded-sm text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          {canFindPeople
            ? 'Filter by target or request ID'
            : 'Filter by actor, target, or request ID'}
        </summary>
        <div className="mt-4 grid gap-4 sm:grid-cols-3">
          {idFilters.map(([field, label]) => (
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
    </>
  )
}

function FilterForm({
  draft,
  active,
  result,
  loading,
  update,
  onApply,
  personName,
  onPersonPicked,
}: {
  draft: Filters
  active: Filters
  result: AuditPage | null
  loading: boolean
  update: (field: keyof Filters, value: string) => void
  onApply: (next: Filters) => void
  personName: (id: string) => string | null
  onPersonPicked: (person: AuditPerson) => void
}) {
  const pendingFilters = JSON.stringify(draft) !== JSON.stringify(active)
  const activeCount = countActive(active)
  const [expanded, setExpanded] = useState(false)
  const toggle = useRef<HTMLButtonElement>(null)
  return (
    <form
      className={cn(pagePanelClassName, 'space-y-4')}
      onSubmit={(event) => {
        event.preventDefault()
        // The Apply button disappears on submit. Keep keyboard focus here
        // while Enter in a field leaves focus in that field.
        if (document.activeElement?.matches('button[type="submit"]'))
          toggle.current?.focus()
        onApply({ ...draft })
      }}
    >
      <div
        role="group"
        aria-label="Investigation presets"
        className="flex flex-wrap gap-2"
      >
        {INVESTIGATIONS.map(({ label, filters }) => (
          <Button
            key={label}
            type="button"
            variant={matchesPreset(active, filters) ? 'secondary' : 'outline'}
            aria-pressed={matchesPreset(active, filters)}
            disabled={loading}
            onClick={() => onApply({ ...draft, ...filters })}
            className="rounded-lg"
          >
            {label}
          </Button>
        ))}
      </div>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1">
          <Label className="sr-only" htmlFor="audit-search">
            Search activity
          </Label>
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
        <Button
          ref={toggle}
          type="button"
          variant="outline"
          className="max-sm:justify-between max-sm:border-none max-sm:px-0 max-sm:shadow-none"
          aria-expanded={expanded}
          aria-controls="audit-advanced"
          onClick={() => setExpanded(!expanded)}
        >
          {activeCount ? `Filters (${activeCount} active)` : 'Filters'}
          <ChevronDown
            aria-hidden
            className={cn('h-4 w-4', expanded && 'rotate-180')}
          />
        </Button>
      </div>
      <div id="audit-advanced" hidden={!expanded}>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <AdvancedFilters
            draft={draft}
            result={result}
            update={update}
            personName={personName}
            onPersonPicked={onPersonPicked}
          />
        </div>
        <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
          For access refusals, choose Denied under Outcome.
        </p>
      </div>
      {pendingFilters && (
        <p role="status" className="text-xs text-warning">
          Apply filters to update the results.
        </p>
      )}
      {(pendingFilters || activeCount > 0) && (
        <div className="flex flex-wrap gap-2">
          {pendingFilters && (
            <Button type="submit" disabled={loading}>
              Apply filters
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              toggle.current?.focus()
              onApply(emptyFilters)
            }}
          >
            Clear filters
          </Button>
        </div>
      )}
    </form>
  )
}

/**
 * The person whose activity to show, found by name or email. An ID that
 * matches nobody (a deleted account's) can still be used as it is.
 */
function PersonFilter({
  id,
  name,
  onChange,
}: {
  id: string
  name: string | null
  onChange: (person: { id: string; name: string | null } | null) => void
}) {
  const [open, setOpen] = useState(false)
  const pick = (person: { id: string; name: string | null }) => {
    onChange(person)
    setOpen(false)
  }
  return (
    <div className="space-y-2">
      <Label htmlFor="audit-person">Person</Label>
      <div className="relative">
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <button
              id="audit-person"
              type="button"
              data-flare-control
              className={cn(
                'flex h-9 w-full items-center justify-between gap-2 rounded-md border border-control bg-transparent px-3 py-1 text-left text-base shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background md:text-sm',
                id && 'pr-9'
              )}
            >
              <span className="truncate">{id ? (name ?? id) : 'Anyone'}</span>
              {/* As the selects beside it; a chosen person has Clear here. */}
              {!id && (
                <ChevronDown
                  className="h-4 w-4 shrink-0 opacity-50"
                  aria-hidden="true"
                />
              )}
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-80 p-0">
            <PersonSearch
              label="Find a person"
              onPick={pick}
              standing={(person) => ({ chosen: person.id === id })}
              empty={(query) => (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => pick({ id: query, name: null })}
                >
                  Filter by this account ID
                </Button>
              )}
            />
          </PopoverContent>
        </Popover>
        {id && (
          <button
            type="button"
            data-flare-control
            aria-label="Clear person"
            onClick={() => onChange(null)}
            className="absolute right-1 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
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

function activityStatus(loading: boolean, error: string | null, total = 0) {
  if (loading) return 'Loading activity…'
  if (error) return 'Activity unavailable'
  return `${total.toLocaleString('en-US')} matching ${total === 1 ? 'event' : 'events'} · newest first`
}

function ActivitySection({
  result,
  loading,
  error,
  active,
  page,
  apply,
  onPage,
  personName,
}: {
  result: AuditPage | null
  loading: boolean
  error: string | null
  active: Filters
  page: number
  apply: (field: AppliedField, value: string) => void
  onPage: (page: number) => void
  personName: (id: string) => string | null
}) {
  const activeCriteria = describeCriteria(active, personName)
  return (
    <section
      className="overflow-hidden rounded-2xl border border-border/60 bg-panel shadow-sm"
      aria-label="Audit events"
      aria-busy={loading}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-6 py-4">
        <h2 className={cardTitleClassName}>Activity</h2>
        <p className="text-xs tabular-nums text-muted-foreground" role="status">
          {activityStatus(loading, error, result?.total)}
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
          <p className="font-semibold">
            {activeCriteria.length
              ? 'No activity matches these filters'
              : 'No activity yet'}
          </p>
          <p className="mt-2 text-sm text-muted-foreground">
            {activeCriteria.length
              ? 'Try a wider time range or clear the filters.'
              : 'Sign-ins, account changes and requests will appear here.'}
          </p>
        </div>
      )}
      {!error && result && result.total > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
          <p className="text-xs text-muted-foreground">
            Page {result.page} of {result.pages}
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
