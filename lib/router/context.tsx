import {
  type ReactNode,
  type TransitionStartFunction,
  createContext,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useInsertionEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import { RouteAnnouncer } from './announcer'

export interface NavigateOptions {
  scroll?: boolean
}

export interface AppRouterInstance {
  push: (href: string, options?: NavigateOptions) => void
  replace: (href: string, options?: NavigateOptions) => void
  refresh: () => void
  back: () => void
  prefetch: (href: string) => void
}

export interface RouterLocation {
  pathname: string
  search: string
  hash: string
}

/** How a visit to a page began. */
export type RouterVisitKind =
  'initial' | 'push' | 'replace' | 'traverse' | 'refresh'

/**
 * One visit to a page, shared by the history entries it makes. A link, a
 * router call, Back or Forward to another visit, and a refresh begin a new
 * visit. Writing the address straight to the history (a filter or a tab)
 * stays in the visit it was made in, and so keeps the page and its data.
 */
export interface RouterVisit {
  id: string
  kind: RouterVisitKind
  /** What `prepareVisit` returned for this visit, such as its page data. */
  data: unknown
}

export interface PrepareVisitInput {
  id: string
  kind: RouterVisitKind
  location: RouterLocation
  /** The visit shown, or on its way, when this one began. */
  previous: RouterVisit | null
}

export interface RouterContextValue extends RouterLocation {
  searchParams: URLSearchParams
  visit: RouterVisit
  router: AppRouterInstance
  navigate: (
    href: string,
    options?: NavigateOptions & {
      replace?: boolean
      transition?: TransitionStartFunction
    }
  ) => void
  /** Reads the page's data again, like `refresh()` without `onRefresh`. */
  revalidate: () => void
}

export interface RouterProviderProps {
  /** Runs first whenever `router.refresh()` is called. */
  onRefresh?: () => void
  onPrefetch?: (href: string) => void
  /**
   * Prepares a visit as it begins, for example by starting to load its
   * page. The page reads the result from `visit.data` once the visit is on
   * screen; until then the page that was there stays.
   */
  prepareVisit?: (input: PrepareVisitInput) => unknown
  children: ReactNode
}

const SPA_PREFIXES = ['/dashboard', '/auth', '/setup'] as const

/**
 * Whether `pathname` belongs to the client-side SPA. Public share pages
 * (`/[user]/[file]`, `/s/folders/*`), short links (`/u/*`), and API endpoints
 * return `false` so navigation performs a native browser load.
 */
export function isSpaPath(pathname: string): boolean {
  return SPA_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  )
}

const VISIT_KEY = '__flareVisit'

// Unique per page load, so entries left from an earlier load never match.
const VISIT_PREFIX = Math.random().toString(36).slice(2, 10)
let visitCount = 0

function createVisitId(): string {
  visitCount += 1
  return `${VISIT_PREFIX}.${visitCount}`
}

function readVisitId(state: unknown): string | null {
  if (!state || typeof state !== 'object') return null
  const id = (state as Record<string, unknown>)[VISIT_KEY]
  return typeof id === 'string' ? id : null
}

/** `state` with the visit recorded in it, keeping whatever else it holds. */
function withVisitId(state: unknown, id: string): unknown {
  if (state === null || state === undefined) return { [VISIT_KEY]: id }
  if (typeof state !== 'object' || Array.isArray(state)) return state
  return { ...state, [VISIT_KEY]: id }
}

/** A link to `/dashboard/upload/` opens `/dashboard/upload`. */
function withoutTrailingSlash(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith('/')
    ? pathname.slice(0, -1)
    : pathname
}

function readWindowLocation(): RouterLocation {
  // Some tests draw links to a string, without a window.
  if (typeof window === 'undefined') {
    return { pathname: '/', search: '', hash: '' }
  }
  return {
    pathname: window.location.pathname,
    search: window.location.search,
    hash: window.location.hash,
  }
}

function hrefOf(location: RouterLocation): string {
  return `${location.pathname}${location.search}${location.hash}`
}

function sameLocation(a: RouterLocation, b: RouterLocation): boolean {
  return a.pathname === b.pathname && a.search === b.search && a.hash === b.hash
}

function samePage(a: RouterLocation, b: RouterLocation): boolean {
  return withoutTrailingSlash(a.pathname) === withoutTrailingSlash(b.pathname)
}

export function resolveSpaUrl(href: string): URL | null {
  try {
    const parsed = new URL(href, window.location.href)
    if (parsed.origin !== window.location.origin) return null
    return isSpaPath(parsed.pathname) ? parsed : null
  } catch {
    return null
  }
}

function applyScroll(target: RouterLocation, previousPathname: string | null) {
  if (target.hash) {
    try {
      const id = decodeURIComponent(target.hash.slice(1))
      const element = id ? document.getElementById(id) : null
      if (element) {
        element.scrollIntoView()
        return
      }
    } catch {
      // Ignore malformed hash encoding.
    }
  }
  if (target.pathname !== previousPathname) {
    window.scrollTo(0, 0)
  }
}

const FALLBACK_VISIT: RouterVisit = { id: 'none', kind: 'initial', data: null }

/** Without a provider, as on share pages and in tests: full page loads. */
function createFallbackRouter(): RouterContextValue {
  const location = readWindowLocation()
  const navigate: RouterContextValue['navigate'] = (href, options) => {
    if (options?.replace) window.location.replace(href)
    else window.location.assign(href)
  }
  const reload = () => window.location.reload()
  return {
    ...location,
    searchParams: new URLSearchParams(location.search),
    visit: FALLBACK_VISIT,
    router: {
      push: (href) => navigate(href),
      replace: (href) => navigate(href, { replace: true }),
      refresh: reload,
      back: () => window.history.back(),
      prefetch: () => {},
    },
    navigate,
    revalidate: reload,
  }
}

const RouterContext = createContext<RouterContextValue | null>(null)

export const LinkStatusContext = createContext<{ pending: boolean }>({
  pending: false,
})

/** Dispatched once a link or router call is on screen and in the address. */
export const ROUTER_NAVIGATE_EVENT = 'flare:navigate'

/**
 * What a state writes to the history once it is on screen, not when the link
 * was clicked, so the address bar and the page shown never disagree while a
 * page loads.
 */
interface HistoryWrite {
  /** `navigate`: a link or router call. `record`: note the visit only. */
  kind: 'navigate' | 'record'
  replace: boolean
  scroll: boolean
}

interface RouterState {
  location: RouterLocation
  visit: RouterVisit
  write: HistoryWrite | null
}

/** A fresh write each time: each one is written once, when it commits. */
function recordVisit(): HistoryWrite {
  return { kind: 'record', replace: true, scroll: false }
}

function observeHistoryWrites(
  internalFlagRef: { current: boolean },
  committedVisitId: () => string | null,
  onExternalWrite: () => void
): () => void {
  const history = window.history
  const originals = {
    pushState: history.pushState,
    replaceState: history.replaceState,
  }
  for (const method of ['pushState', 'replaceState'] as const) {
    const original = originals[method]
    history[method] = function patched(data, unused, url) {
      if (internalFlagRef.current) {
        return original.call(this, data, unused, url)
      }
      // The entry stays in the visit on screen, so Back to it finds its page.
      const id = committedVisitId()
      original.call(this, id ? withVisitId(data, id) : data, unused, url)
      onExternalWrite()
    }
  }
  return () => {
    Object.assign(history, originals)
  }
}

/**
 * Writes the history entry of a state that just committed. The router's own
 * writes are flagged, so `observeHistoryWrites` lets them through.
 */
function writeHistoryEntry(
  state: RouterState,
  write: HistoryWrite,
  internalFlagRef: { current: boolean }
) {
  internalFlagRef.current = true
  try {
    if (write.kind === 'navigate') {
      const url = hrefOf(state.location)
      const entry = { [VISIT_KEY]: state.visit.id }
      const current = `${window.location.pathname}${window.location.search}${window.location.hash}`
      // A link to the address already shown replaces its entry, as the
      // browser does, instead of adding one Back has to skip.
      if (!write.replace && current !== url) {
        window.history.pushState(entry, '', url)
      } else {
        window.history.replaceState(entry, '', url)
      }
    } else {
      window.history.replaceState(
        withVisitId(window.history.state, state.visit.id),
        ''
      )
    }
  } catch {
    // History quotas (Safari limits writes) must not break the page.
  } finally {
    internalFlagRef.current = false
  }
}

/**
 * Writes each state's history entry as it commits, before any effect of its
 * page runs, so the page reads its own address. Scrolls once the new page is
 * on screen, not while the old one still is.
 */
function useHistoryWrites(state: RouterState) {
  const committedRef = useRef<RouterState | null>(null)
  const leftPathnameRef = useRef<string | null>(null)
  const writtenRef = useRef(new WeakSet<HistoryWrite>())
  const settledRef = useRef(new WeakSet<HistoryWrite>())
  const internalWriteRef = useRef(false)

  // A navigation that is still loading: its history write hasn't happened.
  const isNavigating = useCallback((current: RouterState) => {
    const write = current.write
    return (
      write !== null &&
      write.kind === 'navigate' &&
      !writtenRef.current.has(write)
    )
  }, [])

  useInsertionEffect(() => {
    leftPathnameRef.current = committedRef.current?.location.pathname ?? null
    committedRef.current = state
    const write = state.write
    if (!write || writtenRef.current.has(write)) return
    writtenRef.current.add(write)
    writeHistoryEntry(state, write, internalWriteRef)
  }, [state])

  useLayoutEffect(() => {
    const write = state.write
    if (!write || write.kind !== 'navigate' || settledRef.current.has(write))
      return
    settledRef.current.add(write)
    window.dispatchEvent(new Event(ROUTER_NAVIGATE_EVENT))
    if (write.scroll) applyScroll(state.location, leftPathnameRef.current)
  }, [state])

  return { committedRef, internalWriteRef, isNavigating }
}

interface OutsideMovesInput {
  stateRef: { current: RouterState }
  committedRef: { current: RouterState | null }
  internalWriteRef: { current: boolean }
  beginVisit: (
    id: string,
    kind: RouterVisitKind,
    location: RouterLocation,
    previous: RouterVisit
  ) => RouterVisit
  isNavigating: (current: RouterState) => boolean
  show: (next: RouterState) => void
}

/**
 * Follows the moves the router didn't make itself: Back and Forward, and
 * addresses a page writes straight to the history.
 */
function useOutsideMoves({
  stateRef,
  committedRef,
  internalWriteRef,
  beginVisit,
  isNavigating,
  show,
}: OutsideMovesInput) {
  useEffect(() => {
    const onPopState = () => {
      const location = readWindowLocation()
      const current = stateRef.current
      const id = readVisitId(window.history.state)
      // An entry of the visit shown (made by a direct history write), or a
      // native jump to an anchor on this page: the same page, kept as it is.
      if (
        id === current.visit.id ||
        (id === null && samePage(current.location, location))
      ) {
        if (sameLocation(current.location, location)) return
        show({
          location,
          visit: current.visit,
          write: id === null ? recordVisit() : null,
        })
        return
      }
      show({
        location,
        visit: beginVisit(
          id ?? createVisitId(),
          'traverse',
          location,
          current.visit
        ),
        write: id === null ? recordVisit() : null,
      })
    }

    const onExternalWrite = () => {
      const current = stateRef.current
      // Written by the page being left while the next one loads: that
      // page's own entry changed, and the navigation goes on from there.
      if (isNavigating(current)) return
      const location = readWindowLocation()
      if (sameLocation(current.location, location)) return
      if (samePage(current.location, location)) {
        show({ ...current, location })
        return
      }
      show({
        location,
        visit: beginVisit(createVisitId(), 'push', location, current.visit),
        write: recordVisit(),
      })
    }

    window.addEventListener('popstate', onPopState)
    const restoreHistory = observeHistoryWrites(
      internalWriteRef,
      () => committedRef.current?.visit.id ?? null,
      onExternalWrite
    )

    return () => {
      window.removeEventListener('popstate', onPopState)
      restoreHistory()
    }
  }, [beginVisit, committedRef, internalWriteRef, isNavigating, show, stateRef])
}

export function RouterProvider({
  onRefresh,
  onPrefetch,
  prepareVisit,
  children,
}: RouterProviderProps) {
  const [state, setState] = useState<RouterState>(() => {
    const location = readWindowLocation()
    const id = createVisitId()
    return {
      location,
      visit: {
        id,
        kind: 'initial',
        data: prepareVisit?.({ id, kind: 'initial', location, previous: null }),
      },
      write: recordVisit(),
    }
  })

  // The newest state asked for, which may still be on its way to the screen.
  const stateRef = useRef(state)
  const onRefreshRef = useRef(onRefresh)
  const onPrefetchRef = useRef(onPrefetch)
  const prepareVisitRef = useRef(prepareVisit)

  useEffect(() => {
    onRefreshRef.current = onRefresh
  }, [onRefresh])

  useEffect(() => {
    onPrefetchRef.current = onPrefetch
  }, [onPrefetch])

  useEffect(() => {
    prepareVisitRef.current = prepareVisit
  }, [prepareVisit])

  const beginVisit = useCallback(
    (
      id: string,
      kind: RouterVisitKind,
      location: RouterLocation,
      previous: RouterVisit
    ): RouterVisit => ({
      id,
      kind,
      data: prepareVisitRef.current?.({ id, kind, location, previous }),
    }),
    []
  )

  const show = useCallback(
    (
      next: RouterState,
      transition: TransitionStartFunction = startTransition
    ) => {
      stateRef.current = next
      transition(() => {
        setState(next)
      })
    },
    []
  )

  const { committedRef, internalWriteRef, isNavigating } =
    useHistoryWrites(state)
  useOutsideMoves({
    stateRef,
    committedRef,
    internalWriteRef,
    beginVisit,
    isNavigating,
    show,
  })

  const navigate = useCallback<RouterContextValue['navigate']>(
    (href, options) => {
      const replace = options?.replace ?? false
      const scroll = options?.scroll ?? true

      const resolved = resolveSpaUrl(href)
      if (!resolved) {
        if (replace) window.location.replace(href)
        else window.location.assign(href)
        return
      }

      const location: RouterLocation = {
        pathname: withoutTrailingSlash(resolved.pathname),
        search: resolved.search,
        hash: resolved.hash,
      }
      const current = stateRef.current
      show(
        {
          location,
          visit: beginVisit(
            createVisitId(),
            replace ? 'replace' : 'push',
            location,
            current.visit
          ),
          write: { kind: 'navigate', replace, scroll },
        },
        options?.transition
      )
    },
    [beginVisit, show]
  )

  // The page stays on screen, with everything typed into it, until its data
  // has been read again: `refresh()` runs in a transition that lasts until
  // then.
  const reload = useCallback(() => {
    const current = stateRef.current
    show({
      location: current.location,
      visit: beginVisit(
        createVisitId(),
        'refresh',
        current.location,
        current.visit
      ),
      // A navigation still on its way keeps its history write.
      write: isNavigating(current) ? current.write : recordVisit(),
    })
  }, [beginVisit, isNavigating, show])

  const refresh = useCallback(() => {
    onRefreshRef.current?.()
    reload()
  }, [reload])

  const prefetch = useCallback((href: string) => {
    if (!resolveSpaUrl(href)) return
    onPrefetchRef.current?.(href)
  }, [])

  const router = useMemo<AppRouterInstance>(
    () => ({
      push: (href, options) => navigate(href, { ...options, replace: false }),
      replace: (href, options) => navigate(href, { ...options, replace: true }),
      refresh,
      back: () => window.history.back(),
      prefetch,
    }),
    [navigate, refresh, prefetch]
  )

  const { location, visit } = state
  const searchParams = useMemo(
    () => new URLSearchParams(location.search),
    [location.search]
  )

  const value = useMemo<RouterContextValue>(
    () => ({
      ...location,
      searchParams,
      visit,
      router,
      navigate,
      revalidate: reload,
    }),
    [location, searchParams, visit, router, navigate, reload]
  )

  return (
    <RouterContext.Provider value={value}>
      {children}
      <RouteAnnouncer visit={visit.id} />
    </RouterContext.Provider>
  )
}

export function useRouterContext(): RouterContextValue {
  return useContext(RouterContext) ?? createFallbackRouter()
}
