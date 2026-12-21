import {
  Suspense,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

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

import { getSession, useSession } from '@/lib/auth/client'
import { SIGN_IN_PATH } from '@/lib/auth/sign-in'
import type { AppearanceDocument } from '@/lib/customization/schema'
import { showsShareFooter } from '@/lib/customization/sharing'
import {
  RouterProvider,
  resolveSpaUrl,
  useRouterContext,
} from '@/lib/router/context'

import {
  type DashboardShellData,
  type SpaBootstrapPayload,
  type SpaDataResponse,
  type SpaDocumentHead,
  type SpaPageData,
  invalidateRouteDataCache,
  prefetchRouteData,
  readInitialBootstrap,
} from './bootstrap'
import {
  LEGACY_REDIRECTS,
  type PageData,
  type PageResult,
  accountOf,
  createPageData,
  pageResourceOf,
} from './page-data'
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

const NO_RESULT: PageResult = { data: null, error: null, at: 0 }

function DashboardRouteContent({
  normalizedPath,
  pageData,
  shell,
  userId,
  activeError,
  showShareFooter,
  onRetry,
}: {
  normalizedPath: string
  pageData: SpaPageData | null
  shell: DashboardShellData
  userId: string | undefined
  activeError: Error | null
  showShareFooter: boolean
  onRetry: () => void
}) {
  if (activeError) {
    return <DashboardErrorFallback onRetry={onRetry} />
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
  pages,
  onShellUpdate,
}: {
  initialBootstrap: SpaBootstrapPayload
  appearance: AppearanceDocument
  showShareFooter: boolean
  pages: PageData
  onShellUpdate: (update: SpaDataResponse) => void
}) {
  const { pathname, visit, router, revalidate } = useRouterContext()
  const { data: session, status: sessionStatus } = useSession()

  const normalizedPath = normalizePathname(pathname)
  const accountKey = accountOf(session)

  // The visit's data. While a navigation or a refresh loads, its render waits
  // here and the page already on screen stays, with its state, as it did
  // under Next.js. Data read for another account is never shown; a page read
  // signed out stays when someone signs in on it, as setup does.
  const resource = pageResourceOf(visit)
  const forAccount =
    resource !== null &&
    (resource.account === accountKey || resource.account === 'anon')
  const result = forAccount ? use(resource.promise) : NO_RESULT
  const showsPage = forAccount && !result.accountChanged
  const activeData = showsPage ? result.data : null
  const activeError = showsPage ? result.error : null

  const effectiveDashboardShell = activeData?.dashboard ?? null

  useEffect(() => {
    pages.note(session)
  }, [pages, session])

  // Another account signed in (in another tab, say) or this one signed out,
  // seen here or in the server's answer: the page read for the old account
  // goes, and is read again for whoever is signed in now. Account data in
  // queries belongs to its session already (see `ForgetEndedSessions`), so
  // the rest stays, setup's answer included. New roles for the same account
  // keep the page, as before.
  useEffect(() => {
    if (showsPage) return
    invalidateRouteDataCache()
    revalidate()
  }, [showsPage, revalidate])

  // What the server sent with a page, once: Back to an older visit doesn't
  // bring back the appearance it had then.
  const appliedAt = useRef(0)
  useEffect(() => {
    if (!activeData || result.at <= appliedAt.current) return
    appliedAt.current = result.at
    onShellUpdate(activeData)
  }, [activeData, onShellUpdate, result.at])

  const isDashboard = isDashboardPathname(normalizedPath)
  const legacyRedirect = LEGACY_REDIRECTS[normalizedPath]
  const knownRoute = isKnownSpaRoute(normalizedPath)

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

  // Like Next.js's retry: the error stays until the page has been read again.
  function handleDataRetry() {
    invalidateRouteDataCache()
    revalidate()
  }

  const effectiveShowShareFooter =
    activeData?.showShareFooter ?? showShareFooter

  if (!knownRoute || activeData?.notFound) {
    return <NotFoundPage showFooter={effectiveShowShareFooter} />
  }

  const waiting =
    !showsPage || Boolean(legacyRedirect) || Boolean(activeData?.redirectTo)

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
              {waiting ? (
                <DashboardRouteFallback />
              ) : (
                <DashboardRouteContent
                  normalizedPath={normalizedPath}
                  pageData={pageData}
                  shell={shell}
                  userId={session?.user?.id}
                  activeError={activeError}
                  showShareFooter={effectiveShowShareFooter}
                  onRetry={handleDataRetry}
                />
              )}
            </Suspense>
          </ErrorBoundary>
        </DashboardShell>
      </Suspense>
    )
  }

  if (waiting) {
    return <StandaloneRouteFallback />
  }

  if (activeError) {
    return <AppErrorFallback onRetry={handleDataRetry} />
  }

  return (
    <Suspense fallback={<StandaloneRouteFallback />}>
      <StandaloneRouteContent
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
  const [pages] = useState(() => createPageData(bootstrap))

  const handleShellUpdate = useCallback((update: SpaDataResponse) => {
    if (update.appearance) setAppearance(update.appearance)
    if (update.legacyTheme !== undefined) setLegacyTheme(update.legacyTheme)
    if (update.setupComplete !== undefined)
      setSetupComplete(update.setupComplete)
    if (update.showShareFooter !== undefined)
      setShowShareFooter(update.showShareFooter)
    if (update.head) syncDocumentHead(update.head)
  }, [])

  // The page itself is read again by the refresh visit (see page-data.ts).
  const handleRefresh = useCallback(() => {
    invalidateRouteDataCache()
    void getSession().catch(() => null)
  }, [])

  const handlePrefetch = useCallback(
    (href: string) => {
      const resolved = resolveSpaUrl(href)
      if (!resolved) return
      preloadRouteChunk(resolved.pathname)
      prefetchRouteData(href, pages.identity())
    },
    [pages]
  )

  const defaultTheme = appearance.theme.enabled
    ? appearance.theme.defaultMode
    : legacyTheme

  return (
    <RouterProvider
      onRefresh={handleRefresh}
      onPrefetch={handlePrefetch}
      prepareVisit={pages.prepare}
    >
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
                  {/* Shown only if the first page's data isn't in the HTML. */}
                  <Suspense fallback={<StandaloneRouteFallback />}>
                    <SpaRouterView
                      initialBootstrap={bootstrap}
                      appearance={appearance}
                      showShareFooter={showShareFooter}
                      pages={pages}
                      onShellUpdate={handleShellUpdate}
                    />
                  </Suspense>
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
