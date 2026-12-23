import type { AuditQuery } from '@/lib/audit/query'
import {
  AUDIT_OUTCOMES,
  AUDIT_VIA,
  type AuditOutcome,
  type AuditVia,
} from '@/lib/audit/types'

/**
 * The audit log's filters as the form holds them. Applied filters live in the
 * page's address under the same names, so a filtered log can be linked to.
 */
export type Filters = {
  q: string
  category: string
  action: string
  outcome: string
  /** `mcp` for what AI agents did. */
  via: string
  /** `all`, a number of days back, or `custom` with `from` and `to`. */
  range: string
  /** Local date and time, as a `datetime-local` field holds it. */
  from: string
  to: string
  actorId: string
  /** One AI agent, by name. It narrows `via: 'mcp'` and is never set without it. */
  agent: string
  targetId: string
  requestId: string
}

export const emptyFilters: Filters = {
  q: '',
  category: '',
  action: '',
  outcome: '',
  via: '',
  range: 'all',
  from: '',
  to: '',
  actorId: '',
  agent: '',
  targetId: '',
  requestId: '',
}

export const AUDIT_PATH = '/dashboard/audit'

/** The filters sent to the audit API as they are, and kept in the address. */
const TEXT_FILTERS = [
  'q',
  'category',
  'action',
  'outcome',
  'via',
  'actorId',
  'agent',
  'targetId',
  'requestId',
] as const satisfies readonly (keyof AuditQuery & keyof Filters)[]

const RANGES = new Set(['1', '7', '30', 'custom'])
const LOCAL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/
const MAX_LENGTH = 200

type AddressValue = string | string[] | null | undefined

function single(value: AddressValue) {
  return typeof value === 'string' ? value.trim().slice(0, MAX_LENGTH) : ''
}

/**
 * The filters an address asks for. Anything it doesn't recognize is left
 * out, so a mistyped link shows the whole log instead of failing.
 */
export function filtersFromAddress(
  read: (name: string) => AddressValue
): Filters {
  const outcome = single(read('outcome'))
  const via = single(read('agent')) ? 'mcp' : single(read('via'))
  const range = single(read('range'))
  const custom = range === 'custom'
  const local = (name: 'from' | 'to') => {
    const value = single(read(name))
    return custom &&
      LOCAL_TIME.test(value) &&
      !Number.isNaN(new Date(value).getTime())
      ? value
      : ''
  }
  return {
    ...emptyFilters,
    ...Object.fromEntries(
      TEXT_FILTERS.map((field) => [field, single(read(field))])
    ),
    outcome: AUDIT_OUTCOMES.includes(outcome as AuditOutcome) ? outcome : '',
    via: AUDIT_VIA.includes(via as AuditVia) ? via : '',
    range: RANGES.has(range) ? range : 'all',
    from: local('from'),
    to: local('to'),
  }
}

/** The address query for the filters: only the ones that are set. */
export function filtersToAddress(filters: Filters): URLSearchParams {
  const query = new URLSearchParams()
  for (const field of TEXT_FILTERS) {
    const value = filters[field].trim()
    if (value) query.set(field, value)
  }
  if (RANGES.has(filters.range)) {
    query.set('range', filters.range)
    if (filters.range === 'custom') {
      if (filters.from) query.set('from', filters.from)
      if (filters.to) query.set('to', filters.to)
    }
  }
  return query
}

/** The audit log showing what one person did. */
export function activityHref(userId: string) {
  return `${AUDIT_PATH}?${filtersToAddress({ ...emptyFilters, actorId: userId })}`
}

/** The audit API query for the applied filters. */
export function auditQuery(active: Filters, page: number, now = Date.now()) {
  const query = new URLSearchParams({ page: String(page), limit: '50' })
  for (const field of TEXT_FILTERS)
    if (active[field].trim()) query.set(field, active[field].trim())
  if (active.range !== 'all' && active.range !== 'custom')
    query.set(
      'from',
      new Date(now - Number(active.range) * 86400000).toISOString()
    )
  if (active.range === 'custom') {
    if (active.from) query.set('from', new Date(active.from).toISOString())
    if (active.to) query.set('to', new Date(active.to).toISOString())
  }
  return query
}

/** How many filters are applied, for the count beside the heading. */
export function countActive(active: Filters) {
  return Object.entries(active).filter(
    ([key, value]) =>
      value &&
      !['from', 'to'].includes(key) &&
      !(key === 'range' && value === 'all') &&
      !(key === 'via' && active.agent)
  ).length
}
