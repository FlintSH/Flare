import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import { useQueryClient } from '@tanstack/react-query'

import { AppearanceProvider } from '@/components/customization/appearance-provider'
import {
  type DashboardPage,
  PROFILE_ITEM,
  canOpen,
} from '@/components/dashboard/navigation'
import { AuthProvider } from '@/components/providers/auth-provider'
import { InputModality } from '@/components/providers/input-modality'
import { QueryProvider } from '@/components/providers/query-provider'
import { SetupChecker } from '@/components/setup/setup-checker'
import { ThemeProvider } from '@/components/theme/theme-provider'
import { Skeleton } from '@/components/ui/skeleton'
import { Toaster } from '@/components/ui/toaster'

import { getSession, syncClientSession, useSession } from '@/lib/auth/client'
import { SIGN_IN_PATH } from '@/lib/auth/sign-in'
import type { AppearanceDocument } from '@/lib/customization/schema'
import { showsShareFooter } from '@/lib/customization/sharing'
import {
  RouterProvider,
  resolveSpaUrl,
  useRouterContext,
} from '@/lib/router/context'
import { getSetupResumePath } from '@/lib/setup/navigation'

import {
  type DashboardShellData,
  type SpaBootstrapPayload,
  type SpaDataResponse,
  type SpaDocumentHead,
  type SpaPageData,
  fetchRouteData,
  getCachedRouteData,
  invalidateRouteDataCache,
  prefetchRouteData,
  readInitialBootstrap,
  routeDataSearch,
  sessionCacheIdentity,
} from './bootstrap'
import {
  AppErrorFallback,
  DashboardErrorFallback,
  ErrorBoundary,
  NotFoundPage,
} from './pages/error-boundary'
import {
  AuthConnectPage,
  AuthForgotPasswordPage,
  AuthLoginPage,
  AuthRegisterPage,
  AuthResetPasswordPage,
  AuthVerifyEmailPage,
  DashboardAuditPage,
  DashboardFilesPage,
  DashboardPastePage,
  DashboardProfilePage,
  DashboardRolesPage,
  DashboardSettingsPage,
  DashboardShell,
  DashboardUploadPage,
  DashboardUrlsPage,
  DashboardUsersPage,
  SetupPage,
  isDashboardPathname,
  isKnownSpaRoute,
  normalizePathname,
  preloadRouteChunk,
  resolveDocumentTitle,
} from './pages/routes'

interface FetchedRouteState {
  key: string
  sessionIdentity: string
  refreshTick: number
  retryCount: number
  data: SpaDataResponse | null
  error: Error | null
}

interface ScopedDashboardShell {
  sessionIdentity: string
  data: DashboardShellData | null
}

const DASHBOARD_PAGES: ReadonlySet<string> = new Set<DashboardPage>([
  '/dashboard',
  '/dashboard/upload',
  '/dashboard/paste',
  '/dashboard/urls',
  '/dashboard/profile',
  '/dashboard/users',
  '/dashboard/roles',
  '/dashboard/audit',
  '/dashboard/settings',
])

const LEGACY_REDIRECTS: Record<string, string> = {
  '/setup/email': getSetupResumePath('email'),
  '/dashboard/integrations': '/dashboard/profile?section=integrations',
  '/dashboard/upload-profiles':
    '/dashboard/profile?section=uploads#upload-profiles',
}

function isClientImmediateRoute(
  pathname: string,
  search: string,
  hasDashboardShell: boolean,
  hasSavedUploadSettings: boolean,
  hasUserId: boolean
): boolean {
  const normalized = normalizePathname(pathname)
  if (
    normalized === '/auth/reset-password' ||
    normalized === '/auth/verify-email'
  ) {
    return true
  }
  if (!hasDashboardShell) return false
  switch (normalized) {
    case '/dashboard':
    case '/dashboard/urls':
    case '/dashboard/roles':
    case '/dashboard/users':
      return true
    case '/dashboard/paste':
      return hasSavedUploadSettings && hasUserId
    case '/dashboard/audit': {
      const params = new URLSearchParams(search)
      return !params.get('actorId')
    }
    default:
      return false
  }
}

function DashboardRouteFallback() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-9 w-40 rounded-lg" />
      <Skeleton className="h-64 w-full rounded-xl" />
    </div>
  )
}

function StandaloneRouteFallback() {
  return (
    <div className="flex min-h-screen items-center justify-center p-6">
      <Skeleton className="h-80 w-full max-w-md rounded-2xl" />
    </div>
  )
}

function createInitialFetchedState(
  initialBootstrap: SpaBootstrapPayload,
  locationKey: string
): FetchedRouteState {
  const initialIdentity = sessionCacheIdentity(initialBootstrap.session)
  const initialPath = normalizePathname(
    initialBootstrap.path ??
      (typeof window !== 'undefined' ? window.location.pathname : '/')
  )
  const initialSearch = routeDataSearch(
    initialPath,
    initialBootstrap.search ??
      (typeof window !== 'undefined' ? window.location.search : '')
  )
  const initialKey = `${initialPath}${initialSearch}`
  if (
    initialKey === locationKey &&
    (initialBootstrap.page !== undefined ||
      initialBootstrap.redirectTo !== undefined ||
      initialBootstrap.notFound !== undefined)
  ) {
    return {
      key: initialKey,
      sessionIdentity: initialIdentity,
      refreshTick: 0,
      retryCount: 0,
      data: {
        title: initialBootstrap.title,
        appearance: initialBootstrap.appearance,
        legacyTheme: initialBootstrap.legacyTheme,
        recovery: initialBootstrap.recovery,
        setupComplete: initialBootstrap.setupComplete,
        session: initialBootstrap.session,
        showFooter: initialBootstrap.showFooter,
        showShareFooter: initialBootstrap.showShareFooter,
        dashboard: initialBootstrap.dashboard,
        page: initialBootstrap.page,
        redirectTo: initialBootstrap.redirectTo,
        notFound: initialBootstrap.notFound,
      },
      error: null,
    }
  }
  return {
    key: '',
    sessionIdentity: initialIdentity,
    refreshTick: 0,
    retryCount: 0,
    data: null,
    error: null,
  }
}

function DashboardRouteContent({
  normalizedPath,
  pageData,
  shell,
  userId,
  activeError,
  needsFetch,
  immediate,
  showShareFooter,
  onRetry,
}: {
  normalizedPath: string
  pageData: SpaPageData | null
  shell: DashboardShellData
  userId: string | undefined
  activeError: Error | null
  needsFetch: boolean
  immediate: boolean
  showShareFooter: boolean
  onRetry: () => void
}) {
  if (activeError) {
    return <DashboardErrorFallback onRetry={onRetry} />
  }
  if (needsFetch && !pageData && !immediate) {
    return <DashboardRouteFallback />
  }

  switch (normalizedPath) {
    case '/dashboard':
      return (
        <DashboardFilesPage
          data={pageData?.kind === 'dashboard' ? pageData : null}
        />
      )
    case '/dashboard/upload':
      return pageData?.kind === 'upload' ? (
        <DashboardUploadPage data={pageData} />
      ) : (
        <DashboardRouteFallback />
      )
    case '/dashboard/paste':
      if (pageData?.kind === 'paste') {
        return <DashboardPastePage data={pageData} />
      }
      if (shell.saved && userId) {
        return (
          <DashboardPastePage
            data={{ kind: 'paste', saved: shell.saved, owner: userId }}
          />
        )
      }
      return <DashboardRouteFallback />
    case '/dashboard/urls':
      return <DashboardUrlsPage />
    case '/dashboard/profile':
      return pageData?.kind === 'profile' ? (
        <DashboardProfilePage data={pageData} />
      ) : (
        <DashboardRouteFallback />
      )
    case '/dashboard/users':
      return (
        <DashboardUsersPage
          data={pageData?.kind === 'users' ? pageData : null}
        />
      )
    case '/dashboard/roles':
      return <DashboardRolesPage />
    case '/dashboard/audit':
      return (
        <DashboardAuditPage
          data={pageData?.kind === 'audit' ? pageData : null}
        />
      )
    case '/dashboard/settings':
      return pageData?.kind === 'settings' ? (
        <DashboardSettingsPage data={pageData} />
      ) : (
        <DashboardRouteFallback />
      )
    case '/dashboard/customize':
      return <DashboardRouteFallback />
    default:
      return <NotFoundPage showFooter={showShareFooter} />
  }
}

function StandaloneRouteContent({
  normalizedPath,
  pageData,
  showShareFooter,
}: {
  normalizedPath: string
  pageData: SpaPageData | null
  showShareFooter: boolean
}) {
  switch (normalizedPath) {
    case '/auth/login':
      return pageData?.kind === 'login' ? (
        <AuthLoginPage data={pageData} />
      ) : (
        <StandaloneRouteFallback />
      )
    case '/auth/register':
      return pageData?.kind === 'register' ? (
        <AuthRegisterPage data={pageData} />
      ) : (
        <StandaloneRouteFallback />
      )
    case '/auth/forgot-password':
      return (
        <AuthForgotPasswordPage
          data={pageData?.kind === 'forgot-password' ? pageData : null}
        />
      )
    case '/auth/reset-password':
      return (
        <AuthResetPasswordPage
          data={pageData?.kind === 'reset-password' ? pageData : null}
        />
      )
    case '/auth/verify-email':
      return (
        <AuthVerifyEmailPage
          data={pageData?.kind === 'verify-email' ? pageData : null}
        />
      )
    case '/auth/connect':
      return pageData?.kind === 'connect' ? (
        <AuthConnectPage data={pageData} />
      ) : (
        <StandaloneRouteFallback />
      )
    case '/setup':
      return pageData?.kind === 'setup' ? (
        <SetupPage data={pageData} />
      ) : (
        <StandaloneRouteFallback />
      )
    default:
      return <NotFoundPage showFooter={showShareFooter} />
  }
}

function SpaRouterView({
  initialBootstrap,
  appearance,
  showShareFooter,
  onShellUpdate,
  onSessionIdentityChange,
}: {
  initialBootstrap: SpaBootstrapPayload
  appearance: AppearanceDocument
  showShareFooter: boolean
  onShellUpdate: (update: SpaDataResponse) => void
  onSessionIdentityChange: (identity: string) => void
}) {
  const { pathname, search, refreshTick, router } = useRouterContext()
  const { data: session, status: sessionStatus } = useSession()
  const queryClient = useQueryClient()

  const normalizedPath = normalizePathname(pathname)
  const normalizedSearch = routeDataSearch(normalizedPath, search)
  const locationKey = `${normalizedPath}${normalizedSearch}`
  const sessionIdentity = sessionCacheIdentity(session)
  const accountKey = session?.user?.id ?? 'anon'

  const [dashboardShellState, setDashboardShellState] =
    useState<ScopedDashboardShell>(() => ({
      sessionIdentity: sessionCacheIdentity(initialBootstrap.session),
      data: initialBootstrap.dashboard ?? null,
    }))
  const [retryCount, setRetryCount] = useState(0)

  const [fetchedState, setFetchedState] = useState<FetchedRouteState>(() =>
    createInitialFetchedState(initialBootstrap, locationKey)
  )

  const currentSessionIdentityRef = useRef(sessionIdentity)
  const currentUserIdRef = useRef<string | null>(session?.user?.id ?? null)
  const previousSessionIdentityRef = useRef(
    sessionCacheIdentity(initialBootstrap.session)
  )

  useEffect(() => {
    currentSessionIdentityRef.current = sessionIdentity
    currentUserIdRef.current = session?.user?.id ?? null
  }, [session?.user?.id, sessionIdentity])

  // Reset cached route responses, React Query cache, active page state, and
  // account-scoped dashboard shell whenever the active account changes (for
  // example after signing into another account in a different tab).
  useEffect(() => {
    onSessionIdentityChange(sessionIdentity)
    if (previousSessionIdentityRef.current === sessionIdentity) return
    previousSessionIdentityRef.current = sessionIdentity
    invalidateRouteDataCache()
    queryClient.clear()
    setDashboardShellState({ sessionIdentity, data: null })
    setFetchedState({
      key: '',
      sessionIdentity,
      refreshTick,
      retryCount,
      data: null,
      error: null,
    })
  }, [
    onSessionIdentityChange,
    queryClient,
    refreshTick,
    retryCount,
    sessionIdentity,
  ])

  const isDashboard = isDashboardPathname(normalizedPath)
  const legacyRedirect = LEGACY_REDIRECTS[normalizedPath]
  const knownRoute = isKnownSpaRoute(normalizedPath)

  const isPendingRefresh = refreshTick > fetchedState.refreshTick
  const isPendingRetry = retryCount > fetchedState.retryCount

  const stateMatches =
    fetchedState.key === locationKey &&
    fetchedState.sessionIdentity === sessionIdentity &&
    !isPendingRefresh &&
    !isPendingRetry

  const cachedData =
    !stateMatches &&
    !isPendingRefresh &&
    !isPendingRetry &&
    knownRoute &&
    !legacyRedirect
      ? getCachedRouteData(normalizedPath, normalizedSearch, sessionIdentity)
      : null

  const activeData = stateMatches ? fetchedState.data : cachedData
  const activeError = stateMatches ? fetchedState.error : null

  const scopedDashboardShell =
    dashboardShellState.sessionIdentity === sessionIdentity
      ? dashboardShellState.data
      : null
  const effectiveDashboardShell = activeData?.dashboard ?? scopedDashboardShell

  const immediate = isClientImmediateRoute(
    normalizedPath,
    normalizedSearch,
    effectiveDashboardShell !== null,
    effectiveDashboardShell?.saved != null,
    Boolean(session?.user?.id)
  )

  const needsFetch =
    knownRoute &&
    !legacyRedirect &&
    !stateMatches &&
    (!cachedData || isPendingRefresh || isPendingRetry) &&
    (!immediate || isPendingRefresh || isPendingRetry)

  useEffect(() => {
    if (legacyRedirect) {
      router.replace(legacyRedirect)
    }
  }, [legacyRedirect, router])

  useEffect(() => {
    if (!isDashboard || sessionStatus === 'loading') return
    if (!session?.user) {
      router.replace(SIGN_IN_PATH)
      return
    }
    if (session.user.emailAccessRequired) {
      router.replace('/auth/verify-email')
      return
    }
    if (
      DASHBOARD_PAGES.has(normalizedPath) &&
      !canOpen(session.user, normalizedPath as DashboardPage)
    ) {
      router.replace(PROFILE_ITEM.href)
    }
  }, [isDashboard, normalizedPath, router, session, sessionStatus])

  useEffect(() => {
    if (!needsFetch) return

    const controller = new AbortController()
    const force = isPendingRefresh || isPendingRetry

    const requestSessionIdentity = sessionIdentity
    const requestUserId = session?.user?.id ?? null

    fetchRouteData(normalizedPath, normalizedSearch, {
      force,
      signal: controller.signal,
      sessionIdentity: requestSessionIdentity,
    })
      .then((data) => {
        if (
          controller.signal.aborted ||
          currentSessionIdentityRef.current !== requestSessionIdentity
        ) {
          return
        }
        const hasServerSession = data.session !== undefined
        const returnedUserId = data.session?.user?.id ?? null
        const resolvedIdentity = hasServerSession
          ? sessionCacheIdentity(data.session)
          : requestSessionIdentity

        if (hasServerSession && resolvedIdentity !== requestSessionIdentity) {
          if (returnedUserId !== requestUserId) {
            // Cookie already switched to another account (or signed out):
            // drop cached state and reconcile `SessionProvider` to the new
            // account so the tab reloads cleanly under the new identity.
            invalidateRouteDataCache()
            syncClientSession(data.session ?? null)
            return
          }
          // Same account, updated roles or email-verification status:
          // reconcile `SessionProvider` in-place so `stateMatches` stays true
          // and the page renders with the updated permissions without stalling.
          previousSessionIdentityRef.current = resolvedIdentity
          currentSessionIdentityRef.current = resolvedIdentity
          onSessionIdentityChange(resolvedIdentity)
          syncClientSession(data.session ?? null)
        }

        if (data.dashboard) {
          setDashboardShellState({
            sessionIdentity: resolvedIdentity,
            data: data.dashboard,
          })
        }
        onShellUpdate(data)
        if (data.redirectTo) {
          if (resolveSpaUrl(data.redirectTo)) {
            router.replace(data.redirectTo)
          } else {
            window.location.replace(data.redirectTo)
          }
          return
        }
        setFetchedState({
          key: locationKey,
          sessionIdentity: resolvedIdentity,
          refreshTick,
          retryCount,
          data,
          error: null,
        })
      })
      .catch((err: unknown) => {
        if (
          controller.signal.aborted ||
          currentSessionIdentityRef.current !== requestSessionIdentity
        ) {
          return
        }
        setFetchedState({
          key: locationKey,
          sessionIdentity: requestSessionIdentity,
          refreshTick,
          retryCount,
          data: null,
          error:
            err instanceof Error ? err : new Error('Couldn’t load this page'),
        })
      })

    return () => controller.abort()
  }, [
    isPendingRefresh,
    isPendingRetry,
    locationKey,
    needsFetch,
    normalizedPath,
    normalizedSearch,
    onSessionIdentityChange,
    onShellUpdate,
    refreshTick,
    retryCount,
    router,
    session?.user?.id,
    sessionIdentity,
  ])

  const pageData: SpaPageData | null = activeData?.page ?? null

  useEffect(() => {
    document.title = resolveDocumentTitle(
      normalizedPath,
      appearance.brand.name,
      activeData?.title
    )
  }, [normalizedPath, appearance.brand.name, activeData?.title])

  useEffect(() => {
    if (!activeData?.redirectTo) return
    if (resolveSpaUrl(activeData.redirectTo)) {
      router.replace(activeData.redirectTo)
    } else {
      window.location.replace(activeData.redirectTo)
    }
  }, [activeData?.redirectTo, router])

  function handleDataRetry() {
    invalidateRouteDataCache()
    setRetryCount((count) => count + 1)
  }

  const effectiveShowShareFooter =
    activeData?.showShareFooter ?? showShareFooter

  if (!knownRoute || activeData?.notFound) {
    return <NotFoundPage showFooter={effectiveShowShareFooter} />
  }

  if (legacyRedirect || activeData?.redirectTo) {
    return isDashboard ? (
      <DashboardRouteFallback />
    ) : (
      <StandaloneRouteFallback />
    )
  }

  if (isDashboard) {
    const shell = effectiveDashboardShell ?? {
      showFooter: initialBootstrap.showFooter ?? true,
      maxUploadSize: null,
      saved: null,
      features: { agents: false },
    }

    return (
      <Suspense fallback={<StandaloneRouteFallback />}>
        <DashboardShell
          showFooter={shell.showFooter}
          maxUploadSize={shell.maxUploadSize}
          saved={shell.saved}
          features={shell.features}
        >
          <ErrorBoundary
            resetKey={`${accountKey}:${normalizedPath}`}
            fallback={(retry) => <DashboardErrorFallback onRetry={retry} />}
          >
            <Suspense fallback={<DashboardRouteFallback />}>
              <DashboardRouteContent
                key={accountKey}
                normalizedPath={normalizedPath}
                pageData={pageData}
                shell={shell}
                userId={session?.user?.id}
                activeError={activeError}
                needsFetch={needsFetch}
                immediate={immediate}
                showShareFooter={effectiveShowShareFooter}
                onRetry={handleDataRetry}
              />
            </Suspense>
          </ErrorBoundary>
        </DashboardShell>
      </Suspense>
    )
  }

  if (activeError) {
    return <AppErrorFallback onRetry={handleDataRetry} />
  }

  return (
    <Suspense fallback={<StandaloneRouteFallback />}>
      <StandaloneRouteContent
        key={accountKey}
        normalizedPath={normalizedPath}
        pageData={pageData}
        showShareFooter={effectiveShowShareFooter}
      />
    </Suspense>
  )
}

function syncDocumentHead(head: SpaDocumentHead): void {
  if (typeof document === 'undefined') return

  let themeStyle = document.getElementById('theme-initializer')
  if (!themeStyle) {
    themeStyle = document.createElement('style')
    themeStyle.id = 'theme-initializer'
    document.head.appendChild(themeStyle)
  }
  if (themeStyle.textContent !== head.themeCss) {
    themeStyle.textContent = head.themeCss
  }

  const existingCustomCss = document.getElementById('custom-css')
  if (head.customCss) {
    const customStyle = existingCustomCss ?? document.createElement('style')
    customStyle.id = 'custom-css'
    customStyle.setAttribute('data-custom-css', 'true')
    if (customStyle.textContent !== head.customCss) {
      customStyle.textContent = head.customCss
    }
    if (!existingCustomCss) {
      document.head.appendChild(customStyle)
    }
  } else if (existingCustomCss) {
    existingCustomCss.remove()
  }

  document.body?.classList.toggle(
    'font-sans',
    !head.customCss.includes('font-family')
  )

  let iconLink = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
  if (!iconLink) {
    iconLink = document.createElement('link')
    iconLink.rel = 'icon'
    document.head.appendChild(iconLink)
  }
  if (iconLink.getAttribute('href') !== head.favicon.href) {
    iconLink.setAttribute('href', head.favicon.href)
  }
  if (iconLink.getAttribute('type') !== head.favicon.type) {
    iconLink.setAttribute('type', head.favicon.type)
  }
}

export function App({
  initialBootstrap,
}: {
  initialBootstrap?: SpaBootstrapPayload
}) {
  const bootstrap = useMemo(
    () => initialBootstrap ?? readInitialBootstrap(),
    [initialBootstrap]
  )

  const [appearance, setAppearance] = useState<AppearanceDocument>(
    bootstrap.appearance
  )
  const [legacyTheme, setLegacyTheme] = useState<string>(bootstrap.legacyTheme)
  const [setupComplete, setSetupComplete] = useState<boolean | undefined>(
    bootstrap.setupComplete
  )
  const [showShareFooter, setShowShareFooter] = useState<boolean>(
    () =>
      bootstrap.showShareFooter ??
      showsShareFooter(bootstrap.appearance, bootstrap.showFooter ?? true)
  )
  const sessionIdentityRef = useRef(sessionCacheIdentity(bootstrap.session))

  const handleSessionIdentityChange = useCallback((identity: string) => {
    sessionIdentityRef.current = identity
  }, [])

  const handleShellUpdate = useCallback((update: SpaDataResponse) => {
    if (update.appearance) setAppearance(update.appearance)
    if (update.legacyTheme !== undefined) setLegacyTheme(update.legacyTheme)
    if (update.setupComplete !== undefined)
      setSetupComplete(update.setupComplete)
    if (update.showShareFooter !== undefined)
      setShowShareFooter(update.showShareFooter)
    if (update.head) syncDocumentHead(update.head)
  }, [])

  const handleRefresh = useCallback(async () => {
    invalidateRouteDataCache()
    await getSession().catch(() => null)
  }, [])

  const handlePrefetch = useCallback((href: string) => {
    const resolved = resolveSpaUrl(href)
    if (!resolved) return
    preloadRouteChunk(resolved.pathname)
    prefetchRouteData(href, sessionIdentityRef.current)
  }, [])

  const defaultTheme = appearance.theme.enabled
    ? appearance.theme.defaultMode
    : legacyTheme

  return (
    <RouterProvider onRefresh={handleRefresh} onPrefetch={handlePrefetch}>
      <ThemeProvider
        attribute="class"
        defaultTheme={defaultTheme}
        enableSystem
        disableTransitionOnChange
      >
        <QueryProvider>
          <AuthProvider session={bootstrap.session}>
            <AppearanceProvider
              appearance={appearance}
              legacyTheme={legacyTheme}
            >
              <SetupChecker completed={setupComplete} />
              <div className="flex-1">
                <ErrorBoundary
                  fallback={(retry) => <AppErrorFallback onRetry={retry} />}
                >
                  <SpaRouterView
                    initialBootstrap={bootstrap}
                    appearance={appearance}
                    showShareFooter={showShareFooter}
                    onShellUpdate={handleShellUpdate}
                    onSessionIdentityChange={handleSessionIdentityChange}
                  />
                </ErrorBoundary>
              </div>
            </AppearanceProvider>
          </AuthProvider>
        </QueryProvider>
        <Toaster />
        <InputModality />
      </ThemeProvider>
    </RouterProvider>
  )
}

export default App
