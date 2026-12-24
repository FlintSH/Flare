'use client'

import {
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'

import { FileType } from '@/types/components/file'
import { useTheme } from 'next-themes'

import { PERSONAL_APPEARANCE } from '@/components/customization/personal-appearance'

import { copyText } from '@/lib/client/clipboard'
import { openFileSheet } from '@/lib/client/file-sheet'
import { asLink, linkCarriesCredential, searchHold } from '@/lib/client/give'
import { apiRequest } from '@/lib/client/request'
import { LIBRARY_LISTS } from '@/lib/library/changes'
import { type LibraryFilters, libraryHref } from '@/lib/library/contract'
import {
  type Narrowing,
  knownFileTypes,
  suggestFilters,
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

import { useAccountQuery, useAccountRefresh } from '@/hooks/use-account-query'
import { useMatchCount } from '@/hooks/use-match-count'
import { usePermissions } from '@/hooks/use-permissions'
import { useToast } from '@/hooks/use-toast'

import { fileRow, typedGroups } from './find-groups'
import { rememberFind } from './find-memory'

const DEBOUNCE_MS = 150

export type Lookup =
  | { state: 'idle' }
  | { state: 'loading'; query: string; previous: FindResults | null }
  | { state: 'done'; query: string; results: FindResults }
  | { state: 'failed'; query: string }

export interface FindRow {
  value: string
  icon: ReactNode
  title: string
  meta?: string
  /** What Enter does. */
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
  /** What's in the field, as typed. */
  query: string
  /**
   * Where search is. The library's own field narrows the grid below it as you
   * type, so it lists only what belongs to the library and the grid can't
   * show: filters and folders. The overlay, opened with ⌘K on any page, lists
   * files, links, pages and settings too.
   */
  place: 'library' | 'overlay'
  features: InstanceFeatures
  /** Puts the list away. `false` when a row went somewhere: focus stays there. */
  close: (restoreFocus?: boolean) => void
  /**
   * Called before a row leaves the page or opens something over it. The
   * library's field puts back the search it had before these words.
   */
  leaving: () => void
  onManageTags: (start?: 'new') => void
  /** The library's field: adds the filter the words named, in place. */
  narrow?: (changes: Narrowing) => void
  /** The library's field: what's narrowing the grid now. */
  filters?: LibraryFilters
}

type Permissions = ReturnType<typeof usePermissions>
type HoldReason = ReturnType<typeof searchHold>['reason']
export type SuggestionContext = Parameters<typeof suggestFilters>[2]

/** Whatever a row needs from the field it's listed under. */
export interface RowContext {
  user: Permissions['user']
  can: Permissions['can']
  query: string
  trimmed: string
  reason: HoldReason
  inLibrary: boolean
  onFiles: boolean
  pathname: string
  params: ReturnType<typeof useSearchParams>
  filters?: LibraryFilters
  narrow?: (changes: Narrowing) => void
  /** `handsBack`: another address of this page returns the keys to the opener. */
  go: (href: string, handsBack?: boolean) => void
  close: (restoreFocus?: boolean) => void
  leaving: () => void
  onManageTags: (start?: 'new') => void
  openFile: (file: FileType) => void
}

/** Holds the busy flag up while `work` runs, however it ends. */
async function whileBusy(
  setBusy: Dispatch<SetStateAction<boolean>>,
  work: () => Promise<void>
) {
  setBusy(true)
  try {
    await work()
  } finally {
    setBusy(false)
  }
}

/**
 * Every page and setting, and your files, links, folders and filters, for the
 * words in a search field. Typed words are searched once they could mean
 * something; pasted secrets, links and long text never are.
 */
export function useFind({
  query,
  place,
  features,
  close,
  leaving,
  onManageTags,
  narrow,
  filters,
}: FindOptions) {
  const { user, can } = usePermissions()
  const { resolvedTheme } = useTheme()
  const inLibrary = place === 'library'
  const trimmed = query.trim()
  const { go, openFile, onFiles, pathname, params } = useRowNavigation({
    query,
    remember: !!trimmed && !inLibrary,
    close,
    leaving,
  })
  const [busy, setBusy] = useState(false)
  const places = useMemo(() => placesFor(user, features), [user, features])
  const starts = useMemo(
    () => startsFor(user, places, features),
    [user, places, features]
  )
  // Once per change of words: a long paste is scanned once, not per render.
  const { reason, secret: heldTextSecret } = useMemo(
    () => searchHold(query),
    [query]
  )
  const carried =
    reason === 'link' ? linkCarriesCredential(asLink(trimmed) ?? '') : null

  // The filters words could mean come from the account's tags and file types.
  const canFiles = allows(user, 'viewFiles')
  const context = useSuggestionContext(canFiles, filters?.types)

  // Nothing to search when the role can list none of what's searched.
  const canSearch = canFiles || allows(user, 'viewLinks')
  const { lookup, retry } = useLookup(trimmed, !!reason || !canSearch)
  const keptOut = useKeptOut(
    trimmed,
    reason,
    narrowedLibrary(inLibrary, onFiles, params, filters)
  )
  const origin = useSyncExternalStore(
    subscribeToNothing,
    browserOrigin,
    noOrigin
  )

  // With nothing typed the overlay lists the newest files; the library's
  // field has the library right below it.
  const recentRows = useRecentRows(openFile, inLibrary || Boolean(trimmed))

  const ctx: RowContext = {
    user,
    can,
    query,
    trimmed,
    reason,
    inLibrary,
    onFiles,
    pathname,
    params,
    filters,
    narrow,
    go,
    close,
    leaving,
    onManageTags,
    openFile,
  }
  const saveTheme = useSaveTheme(setBusy, close)

  const groups = trimmed
    ? typedGroups(ctx, {
        lookup,
        canFiles,
        context,
        keptOut,
        origin,
        retry,
        held: {
          heldTextSecret,
        },
        places,
        // The theme row names the theme it switches to, once that's known.
        starts: resolvedTheme
          ? starts
          : starts.filter((start) => start.id !== 'theme'),
        theme: { resolved: resolvedTheme, save: saveTheme },
      })
    : recentGroups(recentRows)
  const shown = lookup.state === 'loading' ? markStale(groups) : groups
  const rows = shown.flatMap((group) => group.rows)
  const choosable = rows.filter((row) => !row.stale)

  const copy = useCopyLink()

  return {
    groups: shown,
    rows,
    choosable,
    /** Why the words aren't searched, if they aren't. */
    reason,
    ...listState({
      trimmed,
      reason,
      rows,
      lookup,
      inLibrary,
      carried,
    }),
    busy,
    trimmed,
    copy,
  }
}

/** Address keys that don't narrow what the library's grid shows. */
const UNNARROWING = new Set(['search', 'sortBy', 'groupBy', 'file', 'link'])
const narrowsLibrary = (key: string) => !UNNARROWING.has(key)

/** With nothing typed the overlay lists the newest files. */
const recentGroups = (rows: FindRow[]): FindGroup[] =>
  rows.length ? [{ heading: 'Recent', rows }] : []

/**
 * A folder or filter hides the rest of the library from the grid, so the
 * library's field shows matching files from everywhere as well: its filters,
 * when they narrow.
 */
function narrowedLibrary(
  inLibrary: boolean,
  onFiles: boolean,
  params: ReturnType<typeof useSearchParams>,
  filters: LibraryFilters | undefined
) {
  return inLibrary && onFiles && [...params.keys()].some(narrowsLibrary)
    ? filters
    : undefined
}

/** What the list says about itself beside its rows. */
function listState({
  trimmed,
  reason,
  rows,
  lookup,
  inLibrary,
  carried,
}: {
  trimmed: string
  reason: HoldReason
  rows: FindRow[]
  lookup: Lookup
  inLibrary: boolean
  carried: string | null
}) {
  return {
    linkNoted: carried,
    // Typed words that found nothing (and whose search didn't fail, which
    // its group says): never shown for a secret, a link or long text.
    nothingFound:
      !!trimmed &&
      (!reason || reason === 'short') &&
      !rows.length &&
      lookup.state !== 'loading' &&
      lookup.state !== 'failed',
    announcement: announce(trimmed, lookup.state, inLibrary, rows.length),
    /** New words are on their way to an answer. */
    searching: lookup.state === 'loading',
    /** The words have their answer. */
    answered: lookup.state === 'done',
  }
}

/** Results for earlier words can't be chosen while the new ones load. */
function markStale(groups: FindGroup[]): FindGroup[] {
  return groups.map((group) =>
    RESULT_GROUPS.has(group.heading)
      ? {
          ...group,
          rows: group.rows.map((row) =>
            row.value.startsWith('do:') ? row : { ...row, stale: true }
          ),
        }
      : group
  )
}

/** Copies a link, and says whether it could. */
function useCopyLink() {
  const { toast } = useToast()
  return async (text: string) => {
    if (await copyText(text)) toast({ title: 'Link copied' })
    else
      toast({
        title: 'Couldn’t copy',
        description: 'Open it and copy the address from your browser.',
        variant: 'destructive',
      })
  }
}

/** Where rows go: another page, or a file's sheet over this one. */
function useRowNavigation({
  query,
  remember,
  close,
  leaving,
}: {
  query: string
  /** Whether a file opened from here is the search to come back to. */
  remember: boolean
  close: (restoreFocus?: boolean) => void
  leaving: () => void
}) {
  const router = useRouter()
  const { user } = usePermissions()
  const pathname = usePathname()
  const params = useSearchParams()
  const onFiles = pathname === libraryHref()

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

  const openFile = (file: FileType) => {
    if (remember)
      rememberFind({
        query,
        row: `file:${file.id}`,
        at: Date.now(),
        user: user?.id,
      })
    // Files stays as it was before typing, as for every other row.
    leaving()
    close(false)
    openFileSheet(file.id)
  }

  return { go, openFile, onFiles, pathname, params }
}

/** Saves the other theme as the account's own, then shows it. */
function useSaveTheme(
  setBusy: Dispatch<SetStateAction<boolean>>,
  close: () => void
) {
  const { toast } = useToast()
  const refreshAppearance = useAccountRefresh(PERSONAL_APPEARANCE)
  return (themeMode: 'light' | 'dark') =>
    whileBusy(setBusy, async () => {
      try {
        await apiRequest('/api/customization/preferences', {
          method: 'PATCH',
          body: { themeMode },
          fallback: 'Try again.',
        })
        await refreshAppearance()
        close()
      } catch (failure) {
        toast({
          title: 'Couldn’t switch theme',
          description: failure instanceof Error ? failure.message : undefined,
          variant: 'destructive',
        })
      }
    })
}

/** The groups a search answers, whose rows go stale when new words come. */
const RESULT_GROUPS = new Set(['Files', 'Folders', 'Links'])

const subscribeToNothing = () => () => {}
const browserOrigin = () => window.location.origin
const noOrigin = () => ''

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
): SuggestionContext {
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
function startLookup(current: Lookup, trimmed: string): Lookup {
  // The last answer stays on screen while the next one comes.
  return current.state === 'done' && current.query === trimmed
    ? current
    : {
        state: 'loading',
        query: trimmed,
        previous:
          current.state === 'done'
            ? current.results
            : current.state === 'loading'
              ? current.previous
              : null,
      }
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
  const [lookup, setLookup] = useState<Lookup>(() =>
    held ? { state: 'idle' } : startLookup({ state: 'idle' }, trimmed)
  )
  // New words, or another try, start their lookup in the same render.
  if (lookupFor !== asked) {
    setLookupFor(asked)
    setLookup((current) =>
      held ? { state: 'idle' } : startLookup(current, trimmed)
    )
  }

  // The words in the field now; none once the list has gone.
  const latest = useRef<string | null>('')
  useEffect(
    () => () => {
      latest.current = null
    },
    []
  )
  useEffect(() => {
    latest.current = trimmed
    if (held) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      apiRequest<FindResults>('/api/search', {
        body: { q: trimmed },
        signal: controller.signal,
        fallback: 'Couldn’t search. Try again.',
      }).then(
        (results) => {
          if (latest.current === trimmed)
            setLookup({ state: 'done', query: trimmed, results })
        },
        () => {
          if (!controller.signal.aborted && latest.current === trimmed)
            setLookup({ state: 'failed', query: trimmed })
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
    /** Whether these are still the words in the field. */
  }
}

/**
 * Whether the folder or filters keep a match out of the grid is the grid's
 * own question, so the endpoint that fills it answers, for any words the grid
 * takes: the words counted in the whole library and in this view. (The lookup
 * can't: it wants two letters, and reads the text in images from three; the
 * grid takes one.) `filters` only for the library's field over a narrowed view.
 */
function useKeptOut(
  trimmed: string,
  reason: HoldReason,
  filters: LibraryFilters | undefined
) {
  // The words once typing pauses: what the counts are asked for.
  const [settled, setSettled] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setSettled(trimmed), DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [trimmed])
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

export type Find = ReturnType<typeof useFind>

/** The account's newest files, for the overlay before anything is typed. */
function useRecentRows(
  open: (file: FileType) => void,
  /** Not shown (the library's field, or once there are words). */
  skip: boolean
): FindRow[] {
  const { can, user } = usePermissions()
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
  const canCopy = allows(user, 'shareFiles')
  return skip ? [] : files.map((file) => fileRow(file, open, canCopy))
}
