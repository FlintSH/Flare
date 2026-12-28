import { type ReactNode, useEffect, useMemo, useState } from 'react'

import { FileType } from '@/types/components/file'
import { useTheme } from 'next-themes'

import { PERSONAL_APPEARANCE } from '@/components/customization/personal-appearance'
import { copyAndSay } from '@/components/shared/copy-and-say'

import { openFileSheet, openLinkSheet } from '@/lib/client/file-sheet'
import { asLink, linkCarriesCredential, searchHold } from '@/lib/client/give'
import { apiRequest, errorMessage } from '@/lib/client/request'
import { LIBRARY_LISTS } from '@/lib/library/changes'
import { type LibraryFilters, libraryHref } from '@/lib/library/contract'
import {
  type Narrowing,
  type NarrowingContext,
  isNarrowed,
  knownFileTypes,
} from '@/lib/library/narrowing'
import { type InstanceFeatures, placesFor } from '@/lib/navigation/places'
import { startsFor } from '@/lib/navigation/starts'
import { allows } from '@/lib/permissions/actions'
import {
  usePathname,
  useRouter,
  useSearchParams,
} from '@/lib/router/navigation'
import { type FindResults } from '@/lib/search/contract'
import type { TagView } from '@/lib/tags/constants'

import { toastError } from '@/hooks/toast-error'
import { useAccountQuery, useAccountRefresh } from '@/hooks/use-account-query'
import { useDebounced } from '@/hooks/use-debounced'
import { useMatchCount } from '@/hooks/use-match-count'
import { usePermissions } from '@/hooks/use-permissions'

import { findGroups } from './find-groups'
import { rememberFind } from './find-memory'

const DEBOUNCE_MS = 150

type Lookup =
  | { state: 'idle' | 'failed'; results: null }
  /** The previous answer stays visible while the next one loads. */
  | { state: 'loading'; results: FindResults | null }
  | { state: 'done'; query: string; results: FindResults }

export interface FindRow {
  value: string
  icon: ReactNode
  title: string
  meta?: string
  run: () => void | Promise<void>
  /** What ⌘/Ctrl+Enter copies. */
  copy?: string
  /** An answer to earlier words, shown until the new one comes, not chosen. */
  stale?: boolean
  /** The second line says what the row changes: shown whole, never cut. */
  whole?: boolean
}

export interface FindGroup {
  heading: string
  rows: FindRow[]
  state?: ReactNode
}

export interface FindOptions {
  query: string
  /**
   * Where search is. The library's own field narrows the grid below it as you
   * type, so it lists only what belongs to the library and the grid can't
   * show: filters and folders. The overlay, opened with ⌘K on any page, lists
   * files, links, pages and settings too.
   */
  place: 'library' | 'overlay'
  /** The overlay's, for the pages and settings it lists. */
  features?: InstanceFeatures
  /** Puts the list away. `false` when a row went somewhere: focus stays there. */
  close: (restoreFocus?: boolean) => void
  /**
   * Called before a row leaves the page or opens something over it. The
   * library's field puts back the search it had before these words.
   */
  leaving: () => void
  onManageTags?: (start?: 'new') => void
  /** The library's field: adds the filter the words named, in place. */
  narrow?: (changes: Narrowing) => void
  /** The library's field: what's narrowing the grid now. */
  filters?: LibraryFilters
}

type HoldReason = ReturnType<typeof searchHold>['reason']

/**
 * Every page and setting, and your files, links, folders and filters, for the
 * words in a search field. Typed words are searched once they could mean
 * something; pasted secrets, links and long text never are.
 */
export function useFind(options: FindOptions) {
  const ctx = useRowContext(options)
  const { trimmed, reason, inLibrary, lookup } = ctx
  const groups = findGroups(ctx)
  const rows = groups.flatMap((group) => group.rows)
  return {
    groups,
    rows,
    choosable: rows.filter((row) => !row.stale),
    /** Why the words aren't searched, if they aren't. */
    reason,
    linkNoted: ctx.linkNoted,
    // Typed words that found nothing (and whose search didn't fail, which
    // its group says): never shown for a secret, a link or long text.
    nothingFound:
      !!trimmed &&
      (!reason || reason === 'short') &&
      !rows.length &&
      lookup.state !== 'loading' &&
      lookup.state !== 'failed',
    announcement: announce(trimmed, lookup.state, inLibrary, rows.length),
    searching: lookup.state === 'loading',
    answered: lookup.state === 'done',
    busy: ctx.busy,
    trimmed,
    copy: copyLink,
  }
}

/** Whatever a row needs from the field it's listed under. */
export type RowContext = ReturnType<typeof useRowContext>

function useRowContext(options: FindOptions) {
  const { query, place, features, filters, close } = options
  const { user } = usePermissions()
  const { resolvedTheme } = useTheme()
  const inLibrary = place === 'library'
  const trimmed = query.trim()
  const navigation = useRowNavigation(options, !!trimmed && !inLibrary)
  const [busy, setBusy] = useState(false)
  const places = features ? placesFor(user, features) : []
  const starts = features ? startsFor(user, places, features) : []
  // The compiler doesn't memoize this one: a long paste is scanned once here.
  const { reason, secret } = useMemo(() => searchHold(query), [query])
  const linkNoted =
    reason === 'link' ? linkCarriesCredential(asLink(trimmed) ?? '') : null

  // The filters words could mean come from the account's tags and file types.
  const canFiles = allows(user, 'viewFiles')
  const suggestions = useSuggestionContext(canFiles, filters?.types)

  // Nothing to search when the role can list none of what's searched.
  const canSearch = canFiles || allows(user, 'viewLinks')
  const search = useLookup(trimmed, !!reason || !canSearch)
  // A folder or filter hides the rest of the library from the grid, so the
  // library's field offers the matches from everywhere as well.
  const keptOut = useKeptOut(
    trimmed,
    reason,
    filters && (filters.folder || isNarrowed({ ...filters, search: '' }))
      ? filters
      : undefined
  )

  // With nothing typed the overlay lists the newest files; the library's
  // field has the library right below it.
  const recentFiles = useRecentFiles(inLibrary || Boolean(trimmed))
  const saveTheme = useSaveTheme(setBusy, close)

  return {
    ...options,
    ...navigation,
    ...search,
    user,
    trimmed,
    reason,
    secret,
    linkNoted,
    inLibrary,
    canFiles,
    suggestions,
    keptOut,
    places,
    // The theme row names the theme it switches to, once that's known.
    starts: resolvedTheme
      ? starts
      : starts.filter((start) => start.id !== 'theme'),
    resolvedTheme,
    saveTheme,
    recentFiles,
    busy,
  }
}

/** Copies a link, and says whether it could. */
const copyLink = (link: string) =>
  copyAndSay(link, {
    done: 'Link copied',
    failed: 'Couldn’t copy',
    hint: 'Open it and copy the address from your browser.',
  })

/** Where rows go: another page, or a file's sheet over this one. */
function useRowNavigation(
  { query, close, leaving }: FindOptions,
  /** Whether a file opened from here is the search to come back to. */
  remember: boolean
) {
  const router = useRouter()
  const { user } = usePermissions()
  const pathname = usePathname()
  const params = useSearchParams()
  const onFiles = pathname === libraryHref()

  /** `handsBack`: another address of this page returns the keys to the opener. */
  const go = (href: string, handsBack = onFiles) => {
    // The page you're on is already open, as it is: Files keeps its folder
    // and filters.
    if (href === pathname) return close()
    // Another page takes the keys with it. Files showing another folder, and
    // this page asked to open a form, hand them back to what opened the list.
    close(handsBack && href.startsWith(`${pathname}?`))
    // Typing narrowed Files as a preview; leaving for somewhere else puts
    // its search back first, so Back returns to the view it was.
    leaving()
    router.push(href)
  }

  const beforeSheet = (row: string | null) => {
    if (row) rememberFind({ query, row, at: Date.now(), user: user?.id })
    // Files stays as it was before typing, as for every other row.
    leaving()
    close(false)
  }
  const openFile = (file: FileType) => {
    beforeSheet(remember ? `file:${file.id}` : null)
    openFileSheet(file.id)
  }
  const openLink = (id: string) => {
    beforeSheet(`link:${id}`)
    openLinkSheet(id)
  }

  return { go, openFile, openLink, onFiles, pathname, params }
}

/** Saves the other theme as the account's own, then shows it. */
function useSaveTheme(setBusy: (busy: boolean) => void, close: () => void) {
  const refreshAppearance = useAccountRefresh(PERSONAL_APPEARANCE)
  return async (themeMode: 'light' | 'dark') => {
    setBusy(true)
    try {
      await apiRequest('/api/customization/preferences', {
        method: 'PATCH',
        body: { themeMode },
        fallback: 'Try again.',
      })
      await refreshAppearance()
      close()
    } catch (failure) {
      toastError('Couldn’t switch theme', errorMessage(failure))
    }
    setBusy(false)
  }
}

/** What the status line says about the list. */
function announce(
  trimmed: string,
  state: Lookup['state'],
  inLibrary: boolean,
  count: number
) {
  if (!trimmed || state === 'loading') return ''
  // The library's grid announces its own count of files, and says when its
  // search failed: the list only what it has to offer.
  if (inLibrary)
    return count ? `${count} ${count === 1 ? 'suggestion' : 'suggestions'}` : ''
  return state === 'failed'
    ? 'Couldn’t search'
    : `${count} ${count === 1 ? 'result' : 'results'}`
}

/** The tags and file types that words could name as filters. */
function useSuggestionContext(
  canFiles: boolean,
  chosenTypes: LibraryFilters['types'] | undefined
): NarrowingContext {
  // Suggestions are optional; search works without them.
  const tags = useAccountQuery<TagView[]>(LIBRARY_LISTS.tags, '/api/tags', {
    retry: false,
    enabled: canFiles,
  }).data
  const fileTypes = useAccountQuery<{ types?: unknown }>(
    LIBRARY_LISTS.fileTypes,
    '/api/files/types',
    { retry: false, enabled: canFiles }
  ).data?.types
  // The same types as the library's tokens and Filter panel go by.
  return useMemo(
    () => ({
      tags: Array.isArray(tags) ? tags : [],
      fileTypes: knownFileTypes(fileTypes, chosenTypes),
    }),
    [tags, fileTypes, chosenTypes]
  )
}

/** The lookup a new set of words starts with. */
function startLookup(trimmed: string, held: boolean, current?: Lookup): Lookup {
  if (held) return { state: 'idle', results: null }
  return current?.state === 'done' && current.query === trimmed
    ? current
    : { state: 'loading', results: current?.results ?? null }
}

/**
 * Typed words are asked for after a pause; each new keystroke drops the
 * request before it, and an answer for older words is ignored. `held` words
 * aren't searched at all.
 */
function useLookup(trimmed: string, held: boolean) {
  const [retry, setRetry] = useState(0)
  // The words this lookup is for (and which try): none while they're held.
  const asked = held ? null : `${retry}\n${trimmed}`
  const [lookupFor, setLookupFor] = useState(asked)
  const [lookup, setLookup] = useState<Lookup>(() => startLookup(trimmed, held))
  // New words, or another try, start their lookup in the same render.
  if (lookupFor !== asked) {
    setLookupFor(asked)
    setLookup((current) => startLookup(trimmed, held, current))
  }

  useEffect(() => {
    if (held) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      apiRequest<FindResults>('/api/search', {
        body: { q: trimmed },
        signal: controller.signal,
        fallback: 'Couldn’t search. Try again.',
      }).then(
        (results) => setLookup({ state: 'done', query: trimmed, results }),
        () => {
          if (!controller.signal.aborted)
            setLookup({ state: 'failed', results: null })
        }
      )
    }, DEBOUNCE_MS)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [trimmed, held, retry])

  return {
    lookup,
    retry: () => setRetry((value) => value + 1),
  }
}

/**
 * Whether the folder or filters keep a match out of the grid. The endpoint
 * that fills the grid counts it: the lookup needs two letters, the grid one.
 */
function useKeptOut(
  trimmed: string,
  reason: HoldReason,
  filters: LibraryFilters | undefined
) {
  // The words once typing pauses: what the counts are asked for.
  const settled = useDebounced(trimmed, DEBOUNCE_MS)
  const counted =
    !!filters &&
    (!reason || reason === 'short') &&
    !!trimmed &&
    settled === trimmed
  const everywhere = useMatchCount(trimmed, null, counted).total
  const here = useMatchCount(trimmed, filters ?? null, counted).total
  return (
    counted &&
    everywhere !== undefined &&
    here !== undefined &&
    everywhere > here
  )
}

/** The account's newest files, for the overlay before anything is typed. */
function useRecentFiles(skip: boolean) {
  const { can } = usePermissions()
  const [files, setFiles] = useState<FileType[]>([])
  const enabled = can('files.read') && !skip
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    apiRequest<FileType[]>('/api/files?limit=4', {
      signal: controller.signal,
    }).then(
      (list) => setFiles(Array.isArray(list) ? list : []),
      () => {}
    )
    return () => controller.abort()
  }, [enabled])
  return skip ? [] : files
}
