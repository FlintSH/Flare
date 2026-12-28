/**
 * The library's filters as its search field shows them: every active filter
 * as a token that comes out on its own, the same choices as the Filter
 * panel's buttons, and the filters a few typed letters could mean.
 * Browser-safe.
 */
import { format, isSameDay, isSameMonth, isSameYear } from 'date-fns'

import {
  type FileTypeGroup,
  fileTypeGroup,
  fileTypeLabel,
} from '@/lib/files/file-kind'

import {
  type LibraryFilters,
  UNFILED,
  UNTAGGED,
  VISIBILITY_FILTERS,
  type VisibilityFilter,
} from './contract'

export type NarrowKind = 'type' | 'visibility' | 'tag' | 'date'

/** What a kind of filter narrows by, as a suggestion says it. */
export const NARROW_HINTS: Record<NarrowKind, string> = {
  type: 'File type',
  visibility: 'Access',
  tag: 'Tag',
  date: 'Upload date',
}

export type Narrowing = Partial<LibraryFilters>

/** One active filter. `without` takes only it away. */
export interface FilterToken {
  id: string
  kind: NarrowKind
  label: string
  without: Narrowing
}

/** A filter typed words could mean. `apply` adds it to the ones in effect. */
export interface FilterSuggestion {
  id: string
  kind: NarrowKind
  label: string
  apply: Narrowing
  /**
   * The words are its whole name (`today`), not only its start (`tod`) or
   * another word for it (`photos`).
   */
  exact: boolean
}

export interface NarrowingContext {
  tags: readonly { id: string; name: string }[]
  /** Whether those are still being fetched. */
  tagsLoading?: boolean
  /** The MIME types a filter can name: `knownFileTypes`. */
  fileTypes: readonly string[]
}

/**
 * The MIME types a filter can name: the ones the account's files have, as
 * `GET /api/files/types` lists them, and the ones a view has chosen. A type
 * chosen from an old address stays among them after its last file went, so
 * the field's tokens, its suggestions and the Filter panel agree on what a
 * whole kind is.
 */
export function knownFileTypes(
  listed: unknown,
  chosen: readonly string[] = []
): string[] {
  const types = Array.isArray(listed)
    ? listed.filter((type): type is string => typeof type === 'string')
    : []
  return [...new Set([...types, ...chosen])]
}

const GROUP_WORDS: Record<FileTypeGroup, readonly string[]> = {
  Images: ['image', 'pictures', 'photos'],
  Videos: ['video', 'movies', 'clips'],
  Audio: ['sound', 'music', 'songs'],
  Documents: ['docs', 'text'],
  'Other files': ['archives'],
}

const VISIBILITY_WORDS: Partial<Record<VisibilityFilter, readonly string[]>> = {
  hasPassword: ['locked', 'protected'],
}

/** The account's types under the headings the library uses, in its order. */
export function typeGroups(
  fileTypes: readonly string[]
): { group: FileTypeGroup; types: string[] }[] {
  const byGroup = new Map<FileTypeGroup, string[]>()
  for (const type of [...new Set(fileTypes)].sort()) {
    const group = fileTypeGroup(type)
    byGroup.set(group, [...(byGroup.get(group) ?? []), type])
  }
  return (Object.keys(GROUP_WORDS) as FileTypeGroup[]).flatMap((group) => {
    const types = byGroup.get(group)
    return types ? [{ group, types }] : []
  })
}

const daysAgo = (days: number) => (now: Date) =>
  new Date(now.getFullYear(), now.getMonth(), now.getDate() - days)

/**
 * Upload dates most people mean. Each starts at the reader's midnight and
 * has no end, so it stays the same choice all day.
 */
export const DATE_PRESETS = [
  { id: 'today', label: 'Today', words: [], from: daysAgo(0) },
  {
    id: 'week',
    label: 'Past 7 days',
    words: ['week', 'last week', 'this week', '7 days'],
    from: daysAgo(6),
  },
  {
    id: 'month',
    label: 'Past 30 days',
    words: ['month', 'last month', 'this month', '30 days'],
    from: daysAgo(29),
  },
  {
    id: 'year',
    label: 'This year',
    words: ['year'],
    from: (now: Date) => new Date(now.getFullYear(), 0, 1),
  },
] as const
export type DatePreset = (typeof DATE_PRESETS)[number]

export function presetRange(preset: DatePreset, now: Date): Narrowing {
  return { dateFrom: preset.from(now).toISOString(), dateTo: null }
}

/** The preset the library's dates are, if they are one today. */
export function activePreset(
  filters: Pick<LibraryFilters, 'dateFrom' | 'dateTo'>,
  now: Date
): DatePreset | undefined {
  if (!filters.dateFrom || filters.dateTo) return undefined
  return DATE_PRESETS.find(
    (preset) => preset.from(now).toISOString() === filters.dateFrom
  )
}

const union = <T>(current: readonly T[], added: readonly T[]) => [
  ...new Set([...current, ...added]),
]

/**
 * The chosen types with one more. Out of a whole kind, a type is that type
 * alone: PNG after Images is PNG, not still every image.
 */
export function withType(
  chosen: readonly string[],
  type: string,
  /** Every type of its kind that the account has. */
  kind: readonly string[]
) {
  const picked = new Set(chosen)
  const ofKind = new Set(kind)
  return kind.every((other) => picked.has(other))
    ? [...chosen.filter((other) => !ofKind.has(other)), type]
    : union(chosen, [type])
}

/**
 * Upload dates in as few words as stay clear, in the reader's time zone:
 * this year goes unsaid, and so does a month both ends share. `Nov 3 – 20`,
 * `Since Nov 3`, `Dec 30, 2025 – Jan 2, 2026`.
 */
export function dateRangeLabel(from: Date | null, to: Date | null, now: Date) {
  const day = (date: Date) =>
    format(date, isSameYear(date, now) ? 'MMM d' : 'MMM d, yyyy')
  if (!from || !to) return from ? `Since ${day(from)}` : `Until ${day(to!)}`
  if (isSameDay(from, to)) return day(from)
  if (!isSameYear(from, to))
    return `${format(from, 'MMM d, yyyy')} – ${format(to, 'MMM d, yyyy')}`
  return `${format(from, 'MMM d')} – ${format(to, isSameMonth(from, to) ? 'd' : 'MMM d')}${isSameYear(to, now) ? '' : format(to, ', yyyy')}`
}

/**
 * The library's filters, one token each. A whole group of types (every image
 * type the account has) is one token, named for the group.
 */
export function filterTokens(
  filters: LibraryFilters,
  context: NarrowingContext,
  /** Null until the reader's time zone is known: dates are named in it. */
  now: Date | null
): FilterToken[] {
  const tokens: FilterToken[] = []
  const push = (
    id: string,
    kind: NarrowKind,
    label: string,
    without: Narrowing
  ) => tokens.push({ id, kind, label, without })
  const chosenTypes = new Set(filters.types)
  const without = (types: readonly string[]) => {
    const removed = new Set(types)
    return { types: filters.types.filter((type) => !removed.has(type)) }
  }

  const grouped = new Set<string>()
  for (const { group, types } of typeGroups(context.fileTypes)) {
    if (!types.every((type) => chosenTypes.has(type))) continue
    for (const type of types) grouped.add(type)
    push(`type:${group}`, 'type', group, without(types))
  }
  for (const type of filters.types)
    if (!grouped.has(type))
      push(`type:${type}`, 'type', fileTypeLabel(type), without([type]))

  for (const value of filters.visibility)
    push(
      `visibility:${value}`,
      'visibility',
      VISIBILITY_FILTERS.find((filter) => filter.value === value)?.label ??
        value,
      { visibility: filters.visibility.filter((entry) => entry !== value) }
    )

  if (filters.tag)
    push(
      'tag',
      'tag',
      filters.tag === UNTAGGED
        ? 'Untagged'
        : (context.tags.find((tag) => tag.id === filters.tag)?.name ??
            // Not known by name: the tags are on their way, or it's gone.
            (context.tagsLoading ? 'Tag' : 'Selected tag')),
      { tag: null }
    )

  if (filters.dateFrom || filters.dateTo)
    push(
      'date',
      'date',
      !now
        ? 'Upload date'
        : (activePreset(filters, now)?.label ??
            dateRangeLabel(
              filters.dateFrom ? new Date(filters.dateFrom) : null,
              filters.dateTo ? new Date(filters.dateTo) : null,
              now
            )),
      { dateFrom: null, dateTo: null }
    )
  return tokens
}

/** Lower case, without accents, single spaces. */
const fold = (text: string) =>
  text
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()

/** Whether any of the names, or a word inside one, starts with the query. */
function named(query: string, names: readonly string[]) {
  return names.some((name) => {
    const folded = fold(name)
    return (
      folded.startsWith(query) ||
      folded.split(/[\s/._-]+/).some((word) => word.startsWith(query))
    )
  })
}

/** How people write a type whose name and MIME type don't say it. */
const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'video/quicktime': 'mov',
  'text/plain': 'txt',
}

/** What a type answers to: its name, the ending of its MIME type, and the
 * extension people write where neither says it. */
const typeNames = (type: string) => [
  fileTypeLabel(type),
  type.split('/')[1] ?? type,
  ...(EXTENSIONS[type] ? [EXTENSIONS[type]] : []),
]

/** Shorter text is too vague to suggest a filter for. */
export const SUGGEST_MINIMUM = 2

/**
 * The filters typed words could mean, most likely first, leaving out any
 * already in effect. The whole text has to name the filter: a filter word
 * inside a longer search is part of the search.
 */
export function suggestFilters(
  text: string,
  filters: LibraryFilters,
  context: NarrowingContext,
  now: Date,
  limit = 4
): FilterSuggestion[] {
  const query = fold(text)
  if (query.length < SUGGEST_MINIMUM) return []
  const found: FilterSuggestion[] = []
  const offer = (
    id: string,
    kind: NarrowKind,
    label: string,
    apply: Narrowing,
    active: boolean,
    names: readonly string[] = [label],
    words: readonly string[] = []
  ) => {
    if (active || !named(query, [...names, ...words])) return
    found.push({
      id,
      kind,
      label,
      apply,
      exact: names.some((name) => fold(name) === query),
    })
  }

  const groups = typeGroups(context.fileTypes)
  const chosenTypes = new Set(filters.types)
  for (const { group, types } of groups)
    offer(
      `type:${group}`,
      'type',
      group,
      { types: union(filters.types, types) },
      types.every((type) => chosenTypes.has(type)),
      // The only type of its group goes by the group's name.
      [group, ...(types.length === 1 ? typeNames(types[0]) : [])],
      GROUP_WORDS[group]
    )
  for (const { types } of groups)
    if (types.length > 1) {
      // Under its whole kind a type is in the results but isn't the one
      // chosen: naming it narrows the kind to it, as the Filter panel does.
      const whole = types.every((type) => chosenTypes.has(type))
      for (const type of types)
        offer(
          `type:${type}`,
          'type',
          fileTypeLabel(type),
          { types: withType(filters.types, type, types) },
          !whole && chosenTypes.has(type),
          typeNames(type)
        )
    }

  for (const { value, label } of VISIBILITY_FILTERS)
    offer(
      `visibility:${value}`,
      'visibility',
      label,
      { visibility: union(filters.visibility, [value]) },
      filters.visibility.includes(value),
      [label],
      VISIBILITY_WORDS[value]
    )

  for (const tag of context.tags)
    offer(
      `tag:${tag.id}`,
      'tag',
      tag.name,
      { tag: tag.id },
      filters.tag === tag.id
    )
  if (context.tags.length)
    offer(
      'tag:untagged',
      'tag',
      'Untagged',
      { tag: UNTAGGED },
      filters.tag === UNTAGGED,
      ['Untagged'],
      ['no tag']
    )

  const preset = activePreset(filters, now)
  for (const choice of DATE_PRESETS)
    offer(
      `date:${choice.id}`,
      'date',
      choice.label,
      presetRange(choice, now),
      preset?.id === choice.id,
      [choice.label],
      choice.words
    )

  // What was typed in full comes before what it only begins.
  return found.sort((a, b) => Number(b.exact) - Number(a.exact)).slice(0, limit)
}

/** Whether anything but the folder, order and grouping narrows the library. */
export function isNarrowed(filters: LibraryFilters) {
  return Boolean(
    filters.search ||
    filters.tag ||
    filters.types.length ||
    filters.visibility.length ||
    filters.dateFrom ||
    filters.dateTo
  )
}

/** The filters with every token taken out; the words stay. */
export const NO_FILTERS: Narrowing = {
  tag: null,
  types: [],
  visibility: [],
  dateFrom: null,
  dateTo: null,
}

export const NOTHING_NARROWED: Narrowing = { search: '', ...NO_FILTERS }

/** The longest search an empty library quotes back in full. */
const QUOTED = 40

/**
 * What the library's field says it searches, and is named: the open folder,
 * or everything. A folder whose name isn't in yet is still not the whole
 * library, so the field doesn't say it is.
 */
export function searchPrompt(folder: string | null, name?: string): string {
  if (folder === UNFILED) return 'Search unfiled files'
  if (name) return `Search in ${name}`
  return folder ? 'Search' : 'Search your files'
}

/**
 * What an empty library says when words or filters left nothing in it, and
 * what its button takes out: all of them, so files come back in one press.
 * The folder stays.
 */
export function nothingMatches(
  filters: LibraryFilters,
  /** How many filters are in effect, as the field's tokens count them. */
  filterCount: number
): { title: string; action: string } {
  const words = filters.search.trim()
  const these = filterCount === 1 ? 'this filter' : 'these filters'
  const clear = filterCount === 1 ? 'Clear filter' : 'Clear filters'
  if (!words) return { title: `No files match ${these}`, action: clear }
  const quoted = `“${words.length > QUOTED ? `${words.slice(0, QUOTED)}…` : words}”`
  const found =
    filters.folder === UNFILED
      ? `No unfiled files match ${quoted}`
      : filters.folder
        ? `Nothing in this folder matches ${quoted}`
        : `No files match ${quoted}`
  return filterCount
    ? { title: `${found} with ${these}`, action: 'Clear search and filters' }
    : { title: found, action: 'Clear search' }
}
