'use client'

import {
  type Dispatch,
  type KeyboardEvent,
  type ReactNode,
  type SetStateAction,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'

import { usePathname, useRouter, useSearchParams } from 'next/navigation'

import { FileType } from '@/types/components/file'
import { formatDistanceToNowStrict } from 'date-fns'
import {
  AlertCircle,
  ArrowRight,
  CalendarDays,
  Eye,
  FileText,
  Folder,
  Link as LinkIcon,
  Loader2,
  Moon,
  Plus,
  Search,
  Settings2,
  Shapes,
  ShieldAlert,
  Sun,
  Tag,
  Upload,
  Wrench,
} from 'lucide-react'
import { useTheme } from 'next-themes'

import { PERSONAL_APPEARANCE } from '@/components/customization/personal-appearance'
import { FileTypeIcon } from '@/components/file/file-type-icon'
import { ToastAction } from '@/components/ui/toast'

import { copyText } from '@/lib/client/clipboard'
import { openFileSheet, openLinkSheet } from '@/lib/client/file-sheet'
import {
  SEARCHABLE_MAX,
  asLink,
  linkCarriesCredential,
  searchHold,
  shortenAndCopy,
} from '@/lib/client/give'
import { handOff } from '@/lib/client/handoff'
import { apiRequest } from '@/lib/client/request'
import { hasThumbnail } from '@/lib/files/file-kind'
import { fileUrls, thumbnailLoader } from '@/lib/files/urls'
import { LIBRARY_LISTS } from '@/lib/library/changes'
import {
  type LibraryFilters,
  UNFILED,
  libraryHref,
  readLibraryFilters,
} from '@/lib/library/contract'
import {
  NARROW_HINTS,
  NOTHING_NARROWED,
  type NarrowKind,
  type Narrowing,
  filterTokens,
  isNarrowed,
  knownFileTypes,
  suggestFilters,
} from '@/lib/library/narrowing'
import { shortLinkUrl } from '@/lib/links/schema'
import {
  type InstanceFeatures,
  type Place,
  placesFor,
} from '@/lib/navigation/places'
import {
  type Listed,
  type Start,
  listPlaces,
  startHref,
  startsFor,
} from '@/lib/navigation/starts'
import { allows } from '@/lib/permissions/actions'
import { FIND_LIMIT, type FindResults } from '@/lib/search/contract'
import type { TagView } from '@/lib/tags/schema'
import { formatFileSize } from '@/lib/utils'

import { useAccountQuery, useAccountRefresh } from '@/hooks/use-account-query'
import { useMatchCount } from '@/hooks/use-match-count'
import { newIntentHref } from '@/hooks/use-new-intent'
import { usePermissions } from '@/hooks/use-permissions'
import { useToast } from '@/hooks/use-toast'

const DEBOUNCE_MS = 150

/** A button inside the list keeps Enter and Space, which the field would take. */
export const ownKeys = (event: KeyboardEvent<HTMLButtonElement>) => {
  if (event.key === 'Enter' || event.key === ' ') event.stopPropagation()
}

/** The search a result was last opened from, for the next opening. */
let lastFind: {
  query: string
  row: string
  at: number
  /** Whose: another account signed in in this tab doesn't get it. */
  user: string | undefined
} | null = null
/** How long it's remembered: long enough to look at the next match. */
const RESUME_MS = 5 * 60_000

/** The search to open with again, once, if it's this account's and recent. */
export function takeLastFind(user: string | undefined) {
  const last = lastFind
  lastFind = null
  return last && last.user === user && Date.now() - last.at < RESUME_MS
    ? last
    : null
}
/** Reads it without taking it (React may run an initializer twice). */
export function peekLastFind(user: string | undefined) {
  const last = lastFind
  return last && last.user === user && Date.now() - last.at < RESUME_MS
    ? last
    : null
}

const readable = (url: string) => url.replace(/^https?:\/\//, '')

type Lookup =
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

/** A start with its own picture; the rest make something new. */
const START_ICONS: Record<string, ReactNode> = {
  upload: <Upload className="h-4 w-4" />,
  paste: <FileText className="h-4 w-4" />,
  shorten: <LinkIcon className="h-4 w-4" />,
}

const FILTER_ICONS: Record<NarrowKind, ReactNode> = {
  type: <Shapes className="h-4 w-4" />,
  visibility: <Eye className="h-4 w-4" />,
  tag: <Tag className="h-4 w-4" />,
  date: <CalendarDays className="h-4 w-4" />,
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
type SuggestionContext = Parameters<typeof suggestFilters>[2]

/** Whatever a row needs from the field it's listed under. */
interface RowContext {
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
  const { carried, linkNoted } = credentialNote(user, can, reason, trimmed)

  // The filters words could mean come from the account's tags and file types.
  const canFiles = allows(user, 'viewFiles')
  const context = useSuggestionContext(canFiles, filters?.types)

  // Nothing to search when the role can list none of what's searched.
  const canSearch = canFiles || allows(user, 'viewLinks')
  const { lookup, retry, isLatest } = useLookup(trimmed, !!reason || !canSearch)
  const keptOut = useKeptOut(
    trimmed,
    reason,
    narrowedLibrary(inLibrary, onFiles, params, filters)
  )
  const shorten = useShortenLink(setBusy, isLatest)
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
          linkNoted,
          shorten: (url) =>
            shorten(url, trimmed, () => {
              leaving()
              // Nothing opened, so the keys go back to where they were.
              close()
            }),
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
      linkNoted,
    }),
    busy,
    trimmed,
    copy,
  }
}

/** Address keys that don't narrow what the library's grid shows. */
const UNNARROWING = new Set(['search', 'sortBy', 'groupBy', 'file', 'link'])
const narrowsLibrary = (key: string) => !UNNARROWING.has(key)

/**
 * A credential link this role can't hand to Links: said so, not dropped
 * (and offered as a private paste where that's allowed).
 */
function credentialNote(
  user: Permissions['user'],
  can: Permissions['can'],
  reason: HoldReason,
  trimmed: string
) {
  const carried =
    reason === 'link' ? linkCarriesCredential(asLink(trimmed) ?? '') : null
  const linkNoted =
    Boolean(carried) && !(can('links.create') && allows(user, 'viewLinks'))
  return { carried, linkNoted }
}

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
  linkNoted,
}: {
  trimmed: string
  reason: HoldReason
  rows: FindRow[]
  lookup: Lookup
  inLibrary: boolean
  carried: string | null
  linkNoted: boolean
}) {
  return {
    /** What a credential link carries, when this role can't hand it to Links. */
    linkNoted: linkNoted ? (carried ?? 'a token') : null,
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

/** Everything typed words can mean, in the order the list shows it. */
function typedGroups(
  ctx: RowContext,
  {
    lookup,
    canFiles,
    context,
    keptOut,
    origin,
    retry,
    held,
    places,
    starts,
    theme,
  }: {
    lookup: Lookup
    canFiles: boolean
    context: SuggestionContext
    keptOut: boolean
    origin: string
    retry: () => void
    held: Parameters<typeof heldGroups>[1]
    places: Place[]
    starts: Start[]
    theme: ThemeSwitch
  }
): FindGroup[] {
  const groups = [
    ...heldGroups(ctx, held),
    ...filterGroups(ctx, canFiles, context),
    ...placeGroups(ctx, places, starts, theme),
  ]
  if (!ctx.reason) {
    const found = resultGroups(ctx, lookup, origin, retry)
    // Files come first in the overlay.
    if (found.files) groups.unshift(found.files)
    groups.push(...found.rest)
  }
  addSearchAllRows(ctx, groups, { lookup, canFiles, keptOut, context })
  return groups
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
      lastFind = {
        query,
        row: `file:${file.id}`,
        at: Date.now(),
        user: user?.id,
      }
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
          fallback: 'Your theme couldn’t be saved.',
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
        fallback: 'Search failed.',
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
    isLatest: (words: string) => latest.current === words,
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

/** Shortens a link and copies it, once however fast the presses. */
function useShortenLink(
  setBusy: Dispatch<SetStateAction<boolean>>,
  isLatest: (words: string) => boolean
) {
  const { toast } = useToast()
  const { user } = usePermissions()
  const shortening = useRef(false)
  return (url: string, words: string, done: () => void) => {
    if (shortening.current) return
    shortening.current = true
    return whileBusy(setBusy, async () => {
      try {
        // The same ending as a pasted link's: the address, and the link's
        // sheet.
        const made = await shortenAndCopy(url)
        toast({
          title: made.copied ? 'Short link copied' : 'Short link made',
          description: made.link.replace(/^https?:\/\//, ''),
          action: !allows(user, 'viewLinks') ? undefined : (
            <ToastAction
              altText="Manage the link"
              onClick={() => openLinkSheet(made.id)}
            >
              Manage
            </ToastAction>
          ),
        })
        // The link leaves the field it was in. Words typed while it was
        // being made stay: the field is theirs now.
        if (isLatest(words)) done()
      } catch (failure) {
        toast({
          title: 'Couldn’t shorten the link',
          description: failure instanceof Error ? failure.message : undefined,
          variant: 'destructive',
        })
      }
    }).finally(() => {
      shortening.current = false
    })
  }
}

function placeRow(ctx: RowContext, place: Place): FindRow {
  return {
    value: `place:${place.id}`,
    icon:
      place.group === 'Pages' ? (
        <ArrowRight className="h-4 w-4" />
      ) : place.group === 'Instance settings' ? (
        <Wrench className="h-4 w-4" />
      ) : (
        <Settings2 className="h-4 w-4" />
      ),
    title: place.title,
    meta: place.off ? `Off · turn it on in ${place.off}` : place.where,
    run: () => {
      // A row of a list opens as its form, as a start does.
      if (place.intent)
        return ctx.go(newIntentHref(place.href, place.intent), true)
      if (place.opens !== 'tags') return ctx.go(place.href)
      ctx.leaving()
      ctx.close(false)
      ctx.onManageTags()
    },
  }
}

/** The theme showing now, and how Find saves the other one. */
interface ThemeSwitch {
  resolved: string | undefined
  save: (themeMode: 'light' | 'dark') => Promise<void>
}

/**
 * Something to start. Beneath its place, that row already says where it is;
 * on its own, it says where its form opens.
 */
function startRow(
  ctx: RowContext,
  start: Start,
  beneath: boolean,
  theme: ThemeSwitch
): FindRow {
  if (start.id === 'theme') {
    const dark = theme.resolved === 'dark'
    return {
      value: 'do:theme',
      icon: dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />,
      title: dark ? 'Switch to light theme' : 'Switch to dark theme',
      run: () => {
        ctx.leaving()
        return theme.save(dark ? 'light' : 'dark')
      },
    }
  }
  return {
    value: `do:${start.id}`,
    icon: START_ICONS[start.id] ?? <Plus className="h-4 w-4" />,
    title: start.title,
    meta: beneath ? undefined : start.where,
    run: () => {
      if (start.opens === 'tags') {
        ctx.leaving()
        ctx.close(false)
        return ctx.onManageTags('new')
      }
      const href = startHref(start, {
        pathname: ctx.pathname,
        search: ctx.params.toString(),
      })
      if (href) ctx.go(href, true)
    },
  }
}

/** What a link, a secret or long text can become, since it isn't searched. */
function heldGroups(
  { user, can, query, trimmed, reason, go }: RowContext,
  {
    heldTextSecret,
    linkNoted,
    shorten,
  }: {
    heldTextSecret: string | null
    linkNoted: boolean
    shorten: (url: string) => void | Promise<void>
  }
): FindGroup[] {
  const groups: FindGroup[] = []
  const privatePaste = allows(user, 'createPaste') && allows(user, 'shareFiles')
  const url = reason === 'link' ? asLink(trimmed) : null
  const carries = url ? linkCarriesCredential(url) : null
  if (url && carries && can('links.create') && allows(user, 'viewLinks'))
    // A link holding a token is never shortened from a key press here:
    // Links shows it, and making it public there is a deliberate step.
    groups.push({
      heading: 'Link',
      rows: [
        {
          value: 'do:open-in-links',
          icon: <ShieldAlert className="h-4 w-4" />,
          title: 'Open this link in Links',
          meta: `It carries ${carries}, so it isn’t shortened from here`,
          run: () => {
            handOff({ kind: 'link', url })
            go('/dashboard/urls')
          },
        },
      ],
    })
  // Never shortened from here when it carries a credential, whatever
  // else the role may do.
  else if (url && !carries && can('links.create'))
    groups.push({
      heading: 'Link',
      rows: [
        {
          value: 'do:shorten-this',
          icon: <LinkIcon className="h-4 w-4" />,
          title: `Shorten ${readable(url)}`,
          meta: 'Makes a short link and copies it',
          run: () => shorten(url),
        },
      ],
    })
  // Without short links, a link can still become a paste.
  else if (url && !carries && allows(user, 'createPaste'))
    groups.push({
      heading: 'Link',
      rows: [
        {
          value: 'do:paste-link',
          icon: <FileText className="h-4 w-4" />,
          title: 'Open this link in Paste',
          meta: 'Links aren’t searched',
          run: () => {
            handOff({ kind: 'text', text: url })
            go('/dashboard/paste')
          },
        },
      ],
    })
  // Long text goes to Paste; text holding a secret only as a private
  // paste (the same rule as the paste card).
  // (A secret on several lines, or long, is text to keep, not a search.)
  const asText =
    reason === 'long' ||
    (reason === 'secret' &&
      (/\n/.test(trimmed) || trimmed.length > SEARCHABLE_MAX))
  const textSecret = asText ? heldTextSecret : null
  if (asText && allows(user, 'createPaste') && (!textSecret || privatePaste))
    groups.push({
      heading: 'Text',
      rows: [
        {
          value: 'do:paste-this',
          icon: <FileText className="h-4 w-4" />,
          title: 'Open this text in Paste',
          meta: textSecret
            ? `It holds ${textSecret}, so it opens as a private paste`
            : 'Long text isn’t searched',
          run: () => {
            handOff({ kind: 'text', text: query, private: !!textSecret })
            go('/dashboard/paste')
          },
        },
      ],
    })
  // A credential link the role can't hand to Links: a private paste.
  if (linkNoted && privatePaste)
    groups.push({
      heading: 'Link',
      rows: [
        {
          value: 'do:paste-private',
          icon: <ShieldAlert className="h-4 w-4" />,
          title: 'Open this link in Paste',
          meta: 'As a private paste',
          run: () => {
            handOff({ kind: 'text', text: url ?? trimmed, private: true })
            go('/dashboard/paste')
          },
        },
      ],
    })
  return groups
}

/**
 * Words that name a filter become one: in place in the library's field, or by
 * opening Files with it from anywhere else. Not in the overlay over Files,
 * where it would replace the filters of the library behind it.
 */
function filterGroups(
  { trimmed, reason, inLibrary, onFiles, filters, narrow, go }: RowContext,
  canFiles: boolean,
  context: SuggestionContext
): FindGroup[] {
  if (!canFiles || reason || !(inLibrary || !onFiles)) return []
  const current = filters ?? readLibraryFilters(new URLSearchParams())
  const suggestions = suggestFilters(trimmed, current, context, new Date())
  if (!suggestions.length) return []
  return [
    {
      heading: 'Filters',
      rows: suggestions.map((suggestion) => ({
        value: `filter:${suggestion.id}`,
        icon: FILTER_ICONS[suggestion.kind],
        title: suggestion.label,
        meta: NARROW_HINTS[suggestion.kind],
        run: () =>
          narrow ? narrow(suggestion.apply) : go(libraryHref(suggestion.apply)),
      })),
    },
  ]
}

/**
 * Pages, settings and what can be started are the overlay's; the library's
 * field stays with the library.
 */
function placeGroups(
  ctx: RowContext,
  places: Place[],
  starts: Start[],
  theme: ThemeSwitch
): FindGroup[] {
  if (ctx.inLibrary) return []
  const { goTo, settings } = listPlaces(places, starts, ctx.trimmed)
  const row = (listed: Listed) =>
    listed.start
      ? startRow(ctx, listed.start, listed.beneath, theme)
      : placeRow(ctx, listed.place)
  return [
    ...(goTo.length ? [{ heading: 'Go to', rows: goTo.map(row) }] : []),
    ...(settings.length
      ? [{ heading: 'Settings', rows: settings.map(row) }]
      : []),
  ]
}

/** The searched files, folders and links, and how the search is going. */
function resultGroups(
  ctx: RowContext,
  lookup: Lookup,
  origin: string,
  retry: () => void
): { files: FindGroup | null; rest: FindGroup[] } {
  const { user, query, inLibrary, onFiles, params, filters, narrow } = ctx
  const rest: FindGroup[] = []
  const results =
    lookup.state === 'done'
      ? lookup.results
      : lookup.state === 'loading'
        ? lookup.previous
        : null
  const files = results?.files ?? []
  const links = results?.links ?? []
  const fileRows = files.map((file) =>
    fileRow(file, ctx.openFile, allows(user, 'shareFiles'))
  )
  // The library's grid shows files as you type, so its field doesn't list
  // them again.
  const filesGroup =
    files.length && !inLibrary ? { heading: 'Files', rows: fileRows } : null
  // The folder that's open isn't somewhere to go.
  const folders = (results?.folders ?? []).filter(
    (folder) => !(inLibrary && folder.id === filters?.folder)
  )
  if (folders.length)
    rest.push({
      heading: 'Folders',
      rows: folders.map((folder) => ({
        value: `folder:${folder.id}`,
        icon: <Folder className="h-4 w-4" />,
        title: folder.name,
        // A folder from either list opens with the library's filters
        // still on and without its words: the field's own, which found
        // the folder, or the ones the library behind the overlay had.
        run: () =>
          narrow
            ? narrow({ folder: folder.id })
            : // Over the folder itself, it's already open, as it is: it
              // keeps its words too, as Files does for its own row.
              onFiles && folder.id === params.get('folder')
              ? ctx.close()
              : ctx.go(
                  libraryHref({
                    ...(onFiles &&
                      readLibraryFilters(new URLSearchParams(params))),
                    folder: folder.id,
                    search: '',
                    page: 1,
                  })
                ),
      })),
    })
  if (links.length && !inLibrary)
    rest.push({
      heading: 'Links',
      rows: links.map((link) => ({
        value: `link:${link.id}`,
        icon: <LinkIcon className="h-4 w-4" />,
        title: `/u/${link.shortCode}`,
        meta: `→ ${readable(link.targetUrl)} · ${link.clicks} ${link.clicks === 1 ? 'click' : 'clicks'}`,
        // Its sheet, where it's managed; opening it counts no click.
        run: () => {
          lastFind = {
            query,
            row: `link:${link.id}`,
            at: Date.now(),
            user: user?.id,
          }
          ctx.leaving()
          ctx.close(false)
          openLinkSheet(link.id)
        },
        copy: shortLinkUrl(link.shortCode, origin),
      })),
    })
  // The overlay says it's searching, or that it couldn't; the library's
  // grid says both for itself.
  const loading = lookup.state === 'loading' && !lookup.previous
  const failed = lookup.state === 'failed'
  if (!inLibrary && (loading || failed))
    rest.push({
      heading: 'Your files and links',
      rows: [],
      state: failed ? (
        <span className="flex items-center gap-2 text-destructive">
          <AlertCircle className="h-4 w-4" aria-hidden="true" />
          Couldn’t search.
          <button
            type="button"
            className="underline underline-offset-4"
            onClick={retry}
            // Its own keys: Enter would run a row instead.
            onKeyDown={ownKeys}
          >
            Try again
          </button>
        </span>
      ) : (
        <span className="flex items-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          Searching…
        </span>
      ),
    })
  return { files: filesGroup, rest }
}

/** Adds `row` to the Files group, or a Files group for it at the end. */
function addFilesRow(groups: FindGroup[], row: FindRow) {
  const files = groups.find((group) => group.heading === 'Files')
  if (files) files.rows.push(row)
  else groups.push({ heading: 'Files', rows: [row] })
}

/** The rows that take the words to every file, when that shows more. */
function addSearchAllRows(
  {
    trimmed,
    reason,
    inLibrary,
    onFiles,
    params,
    filters,
    narrow,
    go,
  }: RowContext,
  groups: FindGroup[],
  {
    lookup,
    canFiles,
    keptOut,
    context,
  }: {
    lookup: Lookup
    canFiles: boolean
    keptOut: boolean
    context: SuggestionContext
  }
) {
  // Only an answer to these words says what they'd find: one to earlier
  // words is still in state for a render after the words change.
  const found =
    lookup.state === 'done' && lookup.query === trimmed
      ? lookup.results.files
      : null
  // "All files matching" only when the library has more than is listed,
  // and only for typed words: a link or secret would end up in its address.
  const more = (found?.length ?? 0) >= FIND_LIMIT
  if (canFiles && !reason && !inLibrary && more) {
    const current = onFiles
      ? readLibraryFilters(new URLSearchParams(params))
      : null
    addFilesRow(groups, {
      value: 'do:search-files',
      icon: <Search className="h-4 w-4" />,
      title: `All files matching “${trimmed}”`,
      meta: current ? searchScopeChange(current, context) : undefined,
      whole: true,
      run: () => go(libraryHref({ search: trimmed })),
    })
  }
  // A folder or filter keeps some matches out of the library's grid: one
  // row takes the words to every file, named as the empty library's
  // button for it is. Only when that shows more.
  if (narrow && filters && keptOut) {
    addFilesRow(groups, {
      value: 'do:search-files',
      icon: <Search className="h-4 w-4" />,
      title: 'Search all files',
      meta: searchScopeChange(filters, context),
      whole: true,
      run: () => narrow({ ...NOTHING_NARROWED, folder: null, search: trimmed }),
    })
  }
}

function searchScopeChange(
  filters: LibraryFilters,
  context: SuggestionContext
) {
  const leaves =
    filters.folder === UNFILED ? 'Leaves Unfiled' : 'Leaves this folder'
  const filtered = isNarrowed({ ...filters, search: '' })
  if (!filtered) return filters.folder ? leaves : undefined
  const these =
    filterTokens(filters, context, null).length === 1
      ? 'the filter'
      : 'the filters'
  return filters.folder ? `${leaves} and clears ${these}` : `Clears ${these}`
}

export type Find = ReturnType<typeof useFind>

function fileRow(
  file: FileType,
  open: (file: FileType) => void,
  /** ⌘/Ctrl+Enter copies its link only for a role that may share it. */
  canCopy: boolean
): FindRow {
  const page = fileUrls(file, { origin: window.location.origin }).page
  return {
    value: `file:${file.id}`,
    // A picture tells three image.png apart better than their names.
    icon: hasThumbnail(file) ? (
      <img
        src={thumbnailLoader({ src: fileUrls(file).thumbnail, width: 64 })}
        alt=""
        loading="lazy"
        className="h-full w-full object-cover"
      />
    ) : (
      <FileTypeIcon file={file} className="h-4 w-4" />
    ),
    title: file.name,
    meta: [
      formatDistanceToNowStrict(new Date(file.uploadedAt), {
        addSuffix: true,
      }),
      formatFileSize(file.size),
      file.visibility === 'PUBLIC' ? 'Public' : 'Private',
      file.hasPassword ? 'Password' : null,
    ]
      .filter(Boolean)
      .join(' · '),
    run: () => open(file),
    copy: canCopy ? page : undefined,
  }
}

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
