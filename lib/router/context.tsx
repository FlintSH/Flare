import {
  type ReactNode,
  type TransitionStartFunction,
  createContext,
  startTransition,
  useContext,
  useEffect,
  useInsertionEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import { normalizePathname } from './address'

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

/**
 * Whether `pathname` belongs to the client-side SPA. Public share pages
 * (`/[user]/[file]`, `/s/folders/*`), short links (`/u/*`), and API endpoints
 * return `false` so navigation performs a native browser load.
 */
export const isSpaPath = (pathname: string) =>
  /^\/(?:dashboard|auth|setup)(?:\/|$)/.test(pathname)

const VISIT_KEY = '__flareVisit'
// Unique per page load, so entries left from an earlier load never match.
const VISIT_PREFIX = Math.random().toString(36).slice(2, 10)
let visitCount = 0
const createVisitId = () => `${VISIT_PREFIX}.${++visitCount}`

const readVisitId = (state: unknown) => {
  const id = (state as Record<string, unknown> | null)?.[VISIT_KEY]
  return typeof id === 'string' ? id : null
}

/** `state` with the visit recorded in it, keeping whatever else it holds. */
const withVisitId = (state: unknown, id: string): unknown =>
  state == null
    ? { [VISIT_KEY]: id }
    : typeof state === 'object' && !Array.isArray(state)
      ? { ...state, [VISIT_KEY]: id }
      : state

function readWindowLocation(): RouterLocation {
  // Some tests draw links to a string, without a window.
  if (typeof window === 'undefined')
    return { pathname: '/', search: '', hash: '' }
  const { pathname, search, hash } = window.location
  return { pathname, search, hash }
}

const hrefOf = ({ pathname, search, hash }: RouterLocation) =>
  `${pathname}${search}${hash}`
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
      if (element) return element.scrollIntoView()
    } catch {
      // Ignore malformed hash encoding.
    }
  }
  if (target.pathname !== previousPathname) window.scrollTo(0, 0)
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

const buildState = (
  kind: RouterVisitKind,
  location: RouterLocation,
  write: HistoryWrite | null,
  previous: RouterVisit | null,
  prepareVisit?: RouterProviderProps['prepareVisit'],
  id = createVisitId()
): RouterState => ({
  location,
  visit: {
    id,
    kind,
    data: prepareVisit?.({ id, kind, location, previous }),
  },
  write,
})

function RouteAnnouncer({ visit }: { visit: string }) {
  const region = useRef<HTMLDivElement>(null)
  const previousTitle = useRef<string | undefined>(undefined)
  useEffect(() => {
    const heading = document.title ? null : document.querySelector('h1')
    const title =
      document.title || heading?.innerText || heading?.textContent || ''
    if (previousTitle.current !== undefined && previousTitle.current !== title)
      region.current!.textContent = title
    previousTitle.current = title
  }, [visit])
  return (
    <div ref={region} role="alert" aria-live="assertive" className="sr-only" />
  )
}

export function RouterProvider({
  onRefresh,
  onPrefetch,
  prepareVisit,
  children,
}: RouterProviderProps) {
  const [state, setState] = useState<RouterState>(() =>
    buildState(
      'initial',
      readWindowLocation(),
      recordVisit(),
      null,
      prepareVisit
    )
  )

  const runtimeRef = useRef<{
    state: RouterState
    committed: RouterState | null
    leftPathname: string | null
    written: WeakSet<HistoryWrite>
    settled: WeakSet<HistoryWrite>
    internalWrite: boolean
    callbacks: Pick<
      RouterProviderProps,
      'onRefresh' | 'onPrefetch' | 'prepareVisit'
    >
  }>({
    state,
    committed: null,
    leftPathname: null,
    written: new WeakSet(),
    settled: new WeakSet(),
    internalWrite: false,
    callbacks: { onRefresh, onPrefetch, prepareVisit },
  })

  useEffect(() => {
    runtimeRef.current.callbacks = { onRefresh, onPrefetch, prepareVisit }
  }, [onRefresh, onPrefetch, prepareVisit])

  const actions = useMemo(() => {
    const show = (
      next: RouterState,
      transition: TransitionStartFunction = startTransition
    ) => {
      runtimeRef.current.state = next
      transition(() => setState(next))
    }
    const showVisit = (
      kind: RouterVisitKind,
      location: RouterLocation,
      write: HistoryWrite | null,
      id?: string,
      transition?: TransitionStartFunction
    ) =>
      show(
        buildState(
          kind,
          location,
          write,
          runtimeRef.current.state.visit,
          runtimeRef.current.callbacks.prepareVisit,
          id
        ),
        transition
      )
    const isNavigating = ({ write }: RouterState) =>
      write?.kind === 'navigate' && !runtimeRef.current.written.has(write)
    const navigate: RouterContextValue['navigate'] = (href, options) => {
      const replace = options?.replace ?? false
      const resolved = resolveSpaUrl(href)
      if (!resolved) return nativeNavigate(href, replace)
      showVisit(
        replace ? 'replace' : 'push',
        {
          pathname: normalizePathname(resolved.pathname),
          search: resolved.search,
          hash: resolved.hash,
        },
        { kind: 'navigate', replace, scroll: options?.scroll ?? true },
        undefined,
        options?.transition
      )
    }
    const reload = () => {
      const current = runtimeRef.current.state
      showVisit(
        'refresh',
        current.location,
        isNavigating(current) ? current.write : recordVisit()
      )
    }
    const router: AppRouterInstance = {
      push: (href, options) => navigate(href, { ...options, replace: false }),
      replace: (href, options) => navigate(href, { ...options, replace: true }),
      refresh: () => {
        runtimeRef.current.callbacks.onRefresh?.()
        reload()
      },
      back: () => window.history.back(),
      prefetch: (href) => {
        const url = resolveSpaUrl(href)
        if (url) runtimeRef.current.callbacks.onPrefetch?.(url)
      },
    }
    return { show, showVisit, isNavigating, navigate, reload, router }
  }, [])

  useInsertionEffect(() => {
    const rt = runtimeRef.current
    rt.leftPathname = rt.committed?.location.pathname ?? null
    rt.committed = state
    const write = state.write
    if (!write || rt.written.has(write)) return
    rt.written.add(write)
    rt.internalWrite = true
    try {
      if (write.kind === 'navigate') {
        const url = hrefOf(state.location)
        const entry = { [VISIT_KEY]: state.visit.id }
        if (!write.replace && hrefOf(window.location) !== url)
          window.history.pushState(entry, '', url)
        else window.history.replaceState(entry, '', url)
      } else {
        window.history.replaceState(
          withVisitId(window.history.state, state.visit.id),
          ''
        )
      }
    } catch {
      // History quotas (Safari limits writes) must not break the page.
    } finally {
      rt.internalWrite = false
    }
  }, [state])

  useLayoutEffect(() => {
    const rt = runtimeRef.current
    const write = state.write
    if (!write || write.kind !== 'navigate' || rt.settled.has(write)) return
    rt.settled.add(write)
    window.dispatchEvent(new Event(ROUTER_NAVIGATE_EVENT))
    if (write.scroll) applyScroll(state.location, rt.leftPathname)
  }, [state])

  // Follows moves the router didn't make: Back/Forward and direct history writes.
  useEffect(() => {
    const rt = runtimeRef.current
    const onPopState = () => {
      const location = readWindowLocation()
      const current = rt.state
      const id = readVisitId(window.history.state)
      const write = id === null ? recordVisit() : null
      if (
        id === current.visit.id ||
        (id === null && samePage(current.location, location))
      ) {
        if (hrefOf(current.location) !== hrefOf(location))
          actions.show({ location, visit: current.visit, write })
        return
      }
      actions.showVisit('traverse', location, write, id ?? createVisitId())
    }
    const onExternalWrite = () => {
      const current = rt.state
      if (actions.isNavigating(current)) return
      const location = readWindowLocation()
      if (hrefOf(current.location) === hrefOf(location)) return
      if (samePage(current.location, location))
        actions.show({ ...current, location })
      else actions.showVisit('push', location, recordVisit())
    }
    window.addEventListener('popstate', onPopState)
    const history = window.history
    const originals = {
      pushState: history.pushState,
      replaceState: history.replaceState,
    }
    for (const method of ['pushState', 'replaceState'] as const) {
      const original = originals[method]
      history[method] = function patched(data, unused, url) {
        if (rt.internalWrite) return original.call(this, data, unused, url)
        const id = rt.committed?.visit.id ?? null
        original.call(this, id ? withVisitId(data, id) : data, unused, url)
        onExternalWrite()
      }
    }
    return () => {
      window.removeEventListener('popstate', onPopState)
      Object.assign(history, originals)
    }
  }, [actions])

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
      router: actions.router,
      navigate: actions.navigate,
      revalidate: actions.reload,
    }),
    [location, searchParams, visit, actions]
  )

  return (
    <RouterContext.Provider value={value}>
      {children}
      <RouteAnnouncer visit={visit.id} />
    </RouterContext.Provider>
  )
}

export const useRouterContext = (): RouterContextValue =>
  useContext(RouterContext) ?? createFallbackRouter()
