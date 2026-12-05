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
  visibility: 'Visibility',
  tag: 'Tag',
  date: 'Upload date',
}

/** A change to the library's filters. */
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
  /** The account's tags. */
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

const GROUP_ORDER: readonly FileTypeGroup[] = [
  'Images',
  'Videos',
  'Audio',
  'Documents',
  'Other files',
]

/** Other words for a group of types. */
const GROUP_WORDS: Record<FileTypeGroup, readonly string[]> = {
  Images: ['image', 'pictures', 'photos'],
  Videos: ['video', 'movies', 'clips'],
  Audio: ['sound', 'music', 'songs'],
  Documents: ['docs', 'text'],
  'Other files': ['archives'],
}

const VISIBILITY_WORDS: Record<VisibilityFilter, readonly string[]> = {
  public: [],
  private: [],
  hasPassword: ['locked', 'protected'],
}

export interface TypeGroup {
  group: FileTypeGroup
  types: string[]
}

/** The account's types under the headings the library uses, in its order. */
export function typeGroups(fileTypes: readonly string[]): TypeGroup[] {
  const byGroup = new Map<FileTypeGroup, string[]>()
  for (const type of [...new Set(fileTypes)].sort()) {
    const group = fileTypeGroup(type)
    byGroup.set(group, [...(byGroup.get(group) ?? []), type])
  }
  return GROUP_ORDER.flatMap((group) => {
    const types = byGroup.get(group)
    return types ? [{ group, types }] : []
  })
}

const startOfDay = (date: Date) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate())

/**
 * Upload dates most people mean. Each starts at the reader's midnight and
 * has no end, so it stays the same choice all day.
 */
export const DATE_PRESETS = [
  {
    id: 'today',
    label: 'Today',
    words: [],
    from: (now: Date) => startOfDay(now),
  },
  {
    id: 'week',
    label: 'Past 7 days',
    words: ['week', 'last week', 'this week', '7 days'],
    from: (now: Date) =>
      new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6),
  },
  {
    id: 'month',
    label: 'Past 30 days',
    words: ['month', 'last month', 'this month', '30 days'],
    from: (now: Date) =>
      new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29),
  },
  {
    id: 'year',
    label: 'This year',
    words: ['year'],
    from: (now: Date) => new Date(now.getFullYear(), 0, 1),
  },
] as const
export type DatePreset = (typeof DATE_PRESETS)[number]

/** The dates a preset means right now. */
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
  const chosenTypes = new Set(filters.types)
  const without = (types: readonly string[]) => {
    const removed = new Set(types)
    return { types: filters.types.filter((type) => !removed.has(type)) }
  }

  const grouped = new Set<string>()
  for (const { group, types } of typeGroups(context.fileTypes)) {
    if (!types.every((type) => chosenTypes.has(type))) continue
    for (const type of types) grouped.add(type)
    tokens.push({
      id: `type:${group}`,
      kind: 'type',
      label: group,
      without: without(types),
    })
  }
  for (const type of filters.types)
    if (!grouped.has(type))
      tokens.push({
        id: `type:${type}`,
        kind: 'type',
        label: fileTypeLabel(type),
        without: without([type]),
      })

  for (const value of filters.visibility)
    tokens.push({
      id: `visibility:${value}`,
      kind: 'visibility',
      label:
        VISIBILITY_FILTERS.find((filter) => filter.value === value)?.label ??
        value,
      without: {
        visibility: filters.visibility.filter((entry) => entry !== value),
      },
    })

  if (filters.tag)
    tokens.push({
      id: 'tag',
      kind: 'tag',
      label:
        filters.tag === UNTAGGED
          ? 'Untagged'
          : (context.tags.find((tag) => tag.id === filters.tag)?.name ??
            // Not known by name: the tags are on their way, or it's gone.
            (context.tagsLoading ? 'Tag' : 'Selected tag')),
      without: { tag: null },
    })

  if (filters.dateFrom || filters.dateTo)
    tokens.push({
      id: 'date',
      kind: 'date',
      label: !now
        ? 'Upload date'
        : (activePreset(filters, now)?.label ??
          dateRangeLabel(
            filters.dateFrom ? new Date(filters.dateFrom) : null,
            filters.dateTo ? new Date(filters.dateTo) : null,
            now
          )),
      without: { dateFrom: null, dateTo: null },
    })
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
  const add = (
    suggestion: Omit<FilterSuggestion, 'exact'>,
    /** What the filter is called. */
    names: readonly string[],
    active: boolean,
    /** Other words that bring it up. */
    words: readonly string[] = []
  ) => {
    if (active || !named(query, [...names, ...words])) return
    found.push({
      ...suggestion,
      exact: names.some((name) => fold(name) === query),
    })
  }

  const groups = typeGroups(context.fileTypes)
  const chosenTypes = new Set(filters.types)
  for (const { group, types } of groups)
    add(
      {
        id: `type:${group}`,
        kind: 'type',
        label: group,
        apply: { types: union(filters.types, types) },
      },
      // The only type of its group goes by the group's name.
      [group, ...(types.length === 1 ? typeNames(types[0]) : [])],
      types.every((type) => chosenTypes.has(type)),
      GROUP_WORDS[group]
    )
  for (const { types } of groups)
    if (types.length > 1) {
      // Under its whole kind a type is in the results but isn't the one
      // chosen: naming it narrows the kind to it, as the Filter panel does.
      const whole = types.every((type) => chosenTypes.has(type))
      for (const type of types)
        add(
          {
            id: `type:${type}`,
            kind: 'type',
            label: fileTypeLabel(type),
            apply: { types: withType(filters.types, type, types) },
          },
          typeNames(type),
          !whole && chosenTypes.has(type)
        )
    }

  for (const { value, label } of VISIBILITY_FILTERS)
    add(
      {
        id: `visibility:${value}`,
        kind: 'visibility',
        label,
        apply: { visibility: union(filters.visibility, [value]) },
      },
      [label],
      filters.visibility.includes(value),
      VISIBILITY_WORDS[value]
    )

  for (const tag of context.tags)
    add(
      {
        id: `tag:${tag.id}`,
        kind: 'tag',
        label: tag.name,
        apply: { tag: tag.id },
      },
      [tag.name],
      filters.tag === tag.id
    )
  if (context.tags.length)
    add(
      {
        id: 'tag:untagged',
        kind: 'tag',
        label: 'Untagged',
        apply: { tag: UNTAGGED },
      },
      ['Untagged'],
      filters.tag === UNTAGGED,
      ['no tag']
    )

  const preset = activePreset(filters, now)
  for (const choice of DATE_PRESETS)
    add(
      {
        id: `date:${choice.id}`,
        kind: 'date',
        label: choice.label,
        apply: presetRange(choice, now),
      },
      [choice.label],
      preset?.id === choice.id,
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

/** The filters with every token and the search taken out. */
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
 * the one change that brings files back. Words that are a filter's whole
 * name (`today`, with no file called that) become the filter, where the
 * filter has files. Otherwise the filters go before the words where that
 * finds a file, a folder's search widens to every file, and words that match
 * nothing in the whole library are what goes.
 */
export function nothingMatches(
  filters: LibraryFilters,
  /** How many filters are in effect, as the field's tokens count them. */
  filterCount: number,
  /** The filter the words name in full, if they name one. */
  named?: Pick<FilterSuggestion, 'label' | 'apply'>,
  /**
   * How many files each way out would show, where that was counted: the
   * words in the whole library, the words in this folder with its filters
   * off, and this view with the filter the words name in their place.
   * Uncounted, the nearest change is the one offered.
   */
  elsewhere: { library?: number; folder?: number; named?: number } = {}
): { title: string; action: string; changes: Narrowing } {
  const words = filters.search.trim()
  const quoted = `“${words.length > QUOTED ? `${words.slice(0, QUOTED)}…` : words}”`
  const these = filterCount === 1 ? 'this filter' : 'these filters'
  const clear = filterCount === 1 ? 'Clear filter' : 'Clear filters'
  const found = ((): { title: string; action: string; changes: Narrowing } => {
    if (words && elsewhere.library === 0)
      return {
        title: `No files match ${quoted}`,
        action: 'Clear search',
        changes: { search: '' },
      }
    // The filters go first, unless the folder has no match without them
    // either: then only every file has one.
    if (words && filterCount && !(filters.folder && elsewhere.folder === 0))
      return {
        title: `No files match ${quoted} with ${these}`,
        action: clear,
        changes: NO_FILTERS,
      }
    if (words && filters.folder)
      return {
        title:
          filters.folder === UNFILED
            ? `No unfiled files match ${quoted}`
            : `Nothing in this folder matches ${quoted}`,
        action: 'Search all files',
        changes: { ...NO_FILTERS, folder: null },
      }
    if (words)
      return {
        title: `No files match ${quoted}`,
        action: 'Clear search',
        changes: { search: '' },
      }
    return {
      title: `No files match ${these}`,
      action: clear,
      changes: NO_FILTERS,
    }
  })()
  return words && named && elsewhere.named !== 0
    ? {
        title: found.title,
        action: `Filter by ${named.label}`,
        changes: { ...named.apply, search: '' },
      }
    : found
}
