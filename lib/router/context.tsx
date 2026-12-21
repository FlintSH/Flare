'use client'

import {
  type ReactNode,
  type TransitionStartFunction,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from 'react'

export interface NavigateOptions {
  scroll?: boolean
}

export interface AppRouterInstance {
  push: (href: string, options?: NavigateOptions) => void
  replace: (href: string, options?: NavigateOptions) => void
  refresh: () => void
  back: () => void
  forward: () => void
  prefetch: (href: string) => void
}

export interface RouterLocation {
  pathname: string
  search: string
  hash: string
}

export interface RouterContextValue {
  pathname: string
  search: string
  hash: string
  searchParams: URLSearchParams
  isPending: boolean
  refreshTick: number
  router: AppRouterInstance
  navigate: (
    href: string,
    options?: NavigateOptions & {
      replace?: boolean
      transition?: TransitionStartFunction
    }
  ) => void
}

export interface RouterProviderProps {
  initialUrl?: string
  onRefresh?: () => void | Promise<void>
  onPrefetch?: (href: string) => void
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

const FALLBACK_ORIGIN = 'http://localhost'

function parseLocation(url: string): RouterLocation {
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : FALLBACK_ORIGIN
  try {
    const parsed = new URL(url, origin)
    return {
      pathname: parsed.pathname,
      search: parsed.search,
      hash: parsed.hash,
    }
  } catch {
    return { pathname: '/', search: '', hash: '' }
  }
}

function readWindowLocation(): RouterLocation {
  if (typeof window === 'undefined' || !window.location) {
    return { pathname: '/', search: '', hash: '' }
  }
  return {
    pathname: window.location.pathname || '/',
    search: window.location.search || '',
    hash: window.location.hash || '',
  }
}

export function resolveSpaUrl(href: string): URL | null {
  if (typeof window === 'undefined' || !window.location) {
    try {
      const parsed = new URL(href, FALLBACK_ORIGIN)
      return parsed.origin === FALLBACK_ORIGIN && isSpaPath(parsed.pathname)
        ? parsed
        : null
    } catch {
      return null
    }
  }
  try {
    const parsed = new URL(href, window.location.href)
    if (parsed.origin !== window.location.origin) return null
    return isSpaPath(parsed.pathname) ? parsed : null
  } catch {
    return null
  }
}

function applyScroll(target: URL, previousPathname: string, scroll: boolean) {
  if (!scroll || typeof window === 'undefined') return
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

function createFallbackRouter(): RouterContextValue {
  const location = readWindowLocation()
  const navigate = (
    href: string,
    options?: NavigateOptions & { replace?: boolean }
  ) => {
    if (typeof window === 'undefined') return
    if (options?.replace) window.location.replace(href)
    else window.location.assign(href)
  }
  const router: AppRouterInstance = {
    push: (href, options) => navigate(href, { ...options, replace: false }),
    replace: (href, options) => navigate(href, { ...options, replace: true }),
    refresh: () => {
      if (typeof window !== 'undefined') window.location.reload()
    },
    back: () => {
      if (typeof window !== 'undefined') window.history.back()
    },
    forward: () => {
      if (typeof window !== 'undefined') window.history.forward()
    },
    prefetch: () => {},
  }
  return {
    pathname: location.pathname,
    search: location.search,
    hash: location.hash,
    searchParams: new URLSearchParams(location.search),
    isPending: false,
    refreshTick: 0,
    router,
    navigate,
  }
}

const RouterContext = createContext<RouterContextValue | null>(null)

export const LinkStatusContext = createContext<{ pending: boolean }>({
  pending: false,
})

const ROUTER_NAVIGATE_EVENT = 'flare:navigate'

function writeHistoryState(
  flagRef: { current: boolean },
  replace: boolean,
  nextUrl: string
) {
  if (typeof window === 'undefined' || !window.history) return
  flagRef.current = true
  try {
    if (replace) window.history.replaceState(null, '', nextUrl)
    else window.history.pushState(null, '', nextUrl)
  } finally {
    flagRef.current = false
  }
  window.dispatchEvent(new Event(ROUTER_NAVIGATE_EVENT))
}

function observeHistoryWrites(
  internalFlagRef: { current: boolean },
  onExternalWrite: () => void
): () => void {
  const history = window.history
  const originalPushState = history?.pushState
  const originalReplaceState = history?.replaceState

  if (history && typeof originalPushState === 'function') {
    history.pushState = function patchedPushState(...args) {
      const result = originalPushState.apply(this, args)
      if (!internalFlagRef.current) {
        onExternalWrite()
      }
      return result
    }
  }

  if (history && typeof originalReplaceState === 'function') {
    history.replaceState = function patchedReplaceState(...args) {
      const result = originalReplaceState.apply(this, args)
      if (!internalFlagRef.current) {
        onExternalWrite()
      }
      return result
    }
  }

  return () => {
    if (history && typeof originalPushState === 'function') {
      history.pushState = originalPushState
    }
    if (history && typeof originalReplaceState === 'function') {
      history.replaceState = originalReplaceState
    }
  }
}

export function RouterProvider({
  initialUrl,
  onRefresh,
  onPrefetch,
  children,
}: RouterProviderProps) {
  const [location, setLocation] = useState<RouterLocation>(() =>
    initialUrl ? parseLocation(initialUrl) : readWindowLocation()
  )
  const [refreshTick, setRefreshTick] = useState(0)
  const [isPending, startTransition] = useTransition()

  const locationRef = useRef(location)
  const onRefreshRef = useRef(onRefresh)
  const onPrefetchRef = useRef(onPrefetch)
  const internalHistoryWriteRef = useRef(false)

  useEffect(() => {
    locationRef.current = location
  }, [location])

  useEffect(() => {
    onRefreshRef.current = onRefresh
  }, [onRefresh])

  useEffect(() => {
    onPrefetchRef.current = onPrefetch
  }, [onPrefetch])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const syncLocation = () => {
      const next = readWindowLocation()
      const prev = locationRef.current
      if (
        prev.pathname === next.pathname &&
        prev.search === next.search &&
        prev.hash === next.hash
      ) {
        return
      }
      locationRef.current = next
      startTransition(() => {
        setLocation(next)
      })
    }

    window.addEventListener('popstate', syncLocation)
    const restoreHistory = observeHistoryWrites(
      internalHistoryWriteRef,
      syncLocation
    )

    return () => {
      window.removeEventListener('popstate', syncLocation)
      restoreHistory()
    }
  }, [])

  const navigate = useCallback<RouterContextValue['navigate']>(
    (href, options) => {
      const replace = options?.replace ?? false
      const scroll = options?.scroll ?? true
      const runTransition = options?.transition ?? startTransition

      const resolved = resolveSpaUrl(href)
      if (!resolved) {
        if (typeof window !== 'undefined') {
          if (replace) window.location.replace(href)
          else window.location.assign(href)
        }
        return
      }

      const previousPathname = locationRef.current.pathname
      const nextUrl = `${resolved.pathname}${resolved.search}${resolved.hash}`
      writeHistoryState(internalHistoryWriteRef, replace, nextUrl)

      const nextLocation: RouterLocation = {
        pathname: resolved.pathname,
        search: resolved.search,
        hash: resolved.hash,
      }
      locationRef.current = nextLocation

      runTransition(() => {
        setLocation(nextLocation)
      })

      applyScroll(resolved, previousPathname, scroll)
    },
    []
  )

  const refresh = useCallback(() => {
    const result = onRefreshRef.current?.()
    if (result && typeof result.then === 'function') {
      startTransition(async () => {
        await result
        setRefreshTick((tick) => tick + 1)
      })
    } else {
      startTransition(() => {
        setRefreshTick((tick) => tick + 1)
      })
    }
  }, [])

  const back = useCallback(() => {
    if (typeof window !== 'undefined') window.history.back()
  }, [])

  const forward = useCallback(() => {
    if (typeof window !== 'undefined') window.history.forward()
  }, [])

  const prefetch = useCallback((href: string) => {
    if (!resolveSpaUrl(href)) return
    onPrefetchRef.current?.(href)
  }, [])

  const router = useMemo<AppRouterInstance>(
    () => ({
      push: (href, options) => navigate(href, { ...options, replace: false }),
      replace: (href, options) => navigate(href, { ...options, replace: true }),
      refresh,
      back,
      forward,
      prefetch,
    }),
    [navigate, refresh, back, forward, prefetch]
  )

  const searchParams = useMemo(
    () => new URLSearchParams(location.search),
    [location.search]
  )

  const value = useMemo<RouterContextValue>(
    () => ({
      pathname: location.pathname,
      search: location.search,
      hash: location.hash,
      searchParams,
      isPending,
      refreshTick,
      router,
      navigate,
    }),
    [
      location.pathname,
      location.search,
      location.hash,
      searchParams,
      isPending,
      refreshTick,
      router,
      navigate,
    ]
  )

  return (
    <RouterContext.Provider value={value}>{children}</RouterContext.Provider>
  )
}

export function useRouterContext(): RouterContextValue {
  const context = useContext(RouterContext)
  if (context) return context
  return createFallbackRouter()
}
