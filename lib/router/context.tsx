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

import { normalizePathname } from './address'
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
  onPrefetch?: (url: URL) => void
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

const createVisitId = () => `${VISIT_PREFIX}.${++visitCount}`

function readVisitId(state: unknown): string | null {
  const id =
    state && typeof state === 'object'
      ? (state as Record<string, unknown>)[VISIT_KEY]
      : null
  return typeof id === 'string' ? id : null
}

/** `state` with the visit recorded in it, keeping whatever else it holds. */
function withVisitId(state: unknown, id: string): unknown {
  if (state == null) return { [VISIT_KEY]: id }
  return typeof state === 'object' && !Array.isArray(state)
    ? { ...state, [VISIT_KEY]: id }
    : state
}

function readWindowLocation(): RouterLocation {
  // Some tests draw links to a string, without a window.
  if (typeof window === 'undefined')
    return { pathname: '/', search: '', hash: '' }
  const { pathname, search, hash } = window.location
  return { pathname, search, hash }
}

const hrefOf = ({ pathname, search, hash }: RouterLocation) =>
  `${pathname}${search}${hash}`

const sameLocation = (a: RouterLocation, b: RouterLocation) =>
  hrefOf(a) === hrefOf(b)

const samePage = (a: RouterLocation, b: RouterLocation) =>
  normalizePathname(a.pathname) === normalizePathname(b.pathname)

export function resolveSpaUrl(href: string): URL | null {
  try {
    const parsed = new URL(href, window.location.href)
    return parsed.origin === window.location.origin &&
      isSpaPath(parsed.pathname)
      ? parsed
      : null
  } catch {
    return null
  }
}

const nativeNavigate = (href: string, replace = false) =>
  replace ? window.location.replace(href) : window.location.assign(href)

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
  const navigate: RouterContextValue['navigate'] = (href, options) =>
    nativeNavigate(href, options?.replace)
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
type HistoryWrite =
  { kind: 'navigate'; replace: boolean; scroll: boolean } | { kind: 'record' }

interface RouterState {
  location: RouterLocation
  visit: RouterVisit
  write: HistoryWrite | null
}

/** A fresh write each time: each one is written once, when it commits. */
const recordVisit = (): HistoryWrite => ({ kind: 'record' })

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
      // A link to the address already shown replaces its entry, as the
      // browser does, instead of adding one Back has to skip.
      if (!write.replace && hrefOf(window.location) !== url) {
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
  const callbacksRef = useRef({ onRefresh, onPrefetch, prepareVisit })
  const committedRef = useRef<RouterState | null>(null)
  const leftPathnameRef = useRef<string | null>(null)
  const writtenRef = useRef(new WeakSet<HistoryWrite>())
  const settledRef = useRef(new WeakSet<HistoryWrite>())
  const internalWriteRef = useRef(false)

  useEffect(() => {
    callbacksRef.current = { onRefresh, onPrefetch, prepareVisit }
  }, [onRefresh, onPrefetch, prepareVisit])

  const show = useCallback(
    (
      next: RouterState,
      transition: TransitionStartFunction = startTransition
    ) => {
      stateRef.current = next
      transition(() => setState(next))
    },
    []
  )

  const showVisit = useCallback(
    (
      kind: RouterVisitKind,
      location: RouterLocation,
      write: HistoryWrite | null,
      id = createVisitId(),
      transition?: TransitionStartFunction
    ) => {
      const previous = stateRef.current.visit
      show(
        {
          location,
          visit: {
            id,
            kind,
            data: callbacksRef.current.prepareVisit?.({
              id,
              kind,
              location,
              previous,
            }),
          },
          write,
        },
        transition
      )
    },
    [show]
  )

  // A navigation that is still loading: its history write hasn't happened.
  const isNavigating = useCallback(
    ({ write }: RouterState) =>
      write?.kind === 'navigate' && !writtenRef.current.has(write),
    []
  )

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

  // Follows moves the router didn't make: Back/Forward and direct history writes.
  useEffect(() => {
    const onPopState = () => {
      const location = readWindowLocation()
      const current = stateRef.current
      const id = readVisitId(window.history.state)
      const write = id === null ? recordVisit() : null
      // An entry of the visit shown (made by a direct history write), or a
      // native jump to an anchor on this page: the same page, kept as it is.
      if (
        id === current.visit.id ||
        (id === null && samePage(current.location, location))
      ) {
        if (!sameLocation(current.location, location))
          show({ location, visit: current.visit, write })
        return
      }
      showVisit('traverse', location, write, id ?? createVisitId())
    }

    const onExternalWrite = () => {
      const current = stateRef.current
      // Written by the page being left while the next one loads: that
      // page's own entry changed, and the navigation goes on from there.
      if (isNavigating(current)) return
      const location = readWindowLocation()
      if (sameLocation(current.location, location)) return
      if (samePage(current.location, location)) show({ ...current, location })
      else showVisit('push', location, recordVisit())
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
  }, [isNavigating, show, showVisit])

  const navigate = useCallback<RouterContextValue['navigate']>(
    (href, options) => {
      const replace = options?.replace ?? false
      const scroll = options?.scroll ?? true
      const resolved = resolveSpaUrl(href)
      if (!resolved) return nativeNavigate(href, replace)
      showVisit(
        replace ? 'replace' : 'push',
        {
          pathname: normalizePathname(resolved.pathname),
          search: resolved.search,
          hash: resolved.hash,
        },
        { kind: 'navigate', replace, scroll },
        undefined,
        options?.transition
      )
    },
    [showVisit]
  )

  // The page stays on screen, with everything typed into it, until its data
  // has been read again: `refresh()` runs in a transition that lasts until
  // then.
  const reload = useCallback(() => {
    const current = stateRef.current
    showVisit(
      'refresh',
      current.location,
      // A navigation still on its way keeps its history write.
      isNavigating(current) ? current.write : recordVisit()
    )
  }, [isNavigating, showVisit])

  const refresh = useCallback(() => {
    callbacksRef.current.onRefresh?.()
    reload()
  }, [reload])

  const prefetch = useCallback((href: string) => {
    const url = resolveSpaUrl(href)
    if (url) callbacksRef.current.onPrefetch?.(url)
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
