import { Suspense, use, useCallback, useEffect, useRef, useState } from 'react'

import { ThemeProvider } from 'next-themes'

import { AppearanceProvider } from '@/components/customization/appearance-provider'
import {
  PROFILE_ITEM,
  canOpen,
  isDashboardPage,
} from '@/components/dashboard/navigation'
import { AuthProvider } from '@/components/providers/auth-provider'
import { InputModality } from '@/components/providers/input-modality'
import { QueryProvider } from '@/components/providers/query-provider'
import { Skeleton } from '@/components/ui/skeleton'
import { Toaster } from '@/components/ui/toaster'

import { getSession, useSession } from '@/lib/auth/client'
import { SIGN_IN_PATH } from '@/lib/auth/sign-in'
import type { AppearanceDocument } from '@/lib/customization/schema'
import { normalizePathname } from '@/lib/router/address'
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
  prefetchPage,
} from './bootstrap'
import {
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
  preloadRouteChunk,
} from './pages/routes'

function DashboardRouteFallback() {
  return (
    <div data-page-loading className="space-y-4">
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

interface RouteProps {
  path: string
  data: SpaPageData | null
  showShareFooter: boolean
}

function DashboardRouteContent({
  path,
  data,
  shell,
  userId,
  activeError,
  showShareFooter,
  onRetry,
}: RouteProps & {
  shell: DashboardShellData
  userId: string | undefined
  activeError: Error | null
  onRetry: () => void
}) {
  if (activeError) {
    return <DashboardErrorFallback onRetry={onRetry} />
  }

  switch (path) {
    case '/dashboard':
      return (
        <DashboardFilesPage data={data?.kind === 'dashboard' ? data : null} />
      )
    case '/dashboard/upload':
      if (data?.kind === 'upload') return <DashboardUploadPage data={data} />
      break
    case '/dashboard/paste':
      if (data?.kind === 'paste') return <DashboardPastePage data={data} />
      if (shell.saved && userId) {
        return (
          <DashboardPastePage
            data={{ kind: 'paste', saved: shell.saved, owner: userId }}
          />
        )
      }
      break
    case '/dashboard/urls':
      return <DashboardUrlsPage />
    case '/dashboard/profile':
      if (data?.kind === 'profile') return <DashboardProfilePage data={data} />
      break
    case '/dashboard/users':
      return <DashboardUsersPage />
    case '/dashboard/roles':
      return <DashboardRolesPage />
    case '/dashboard/audit':
      return <DashboardAuditPage data={data?.kind === 'audit' ? data : null} />
    case '/dashboard/settings':
      if (data?.kind === 'settings')
        return <DashboardSettingsPage data={data} />
      break
    default:
      return <NotFoundPage showFooter={showShareFooter} />
  }
  return <DashboardRouteFallback />
}

function StandaloneRouteContent({ path, data, showShareFooter }: RouteProps) {
  switch (path) {
    case '/auth/login':
      if (data?.kind === 'login') return <AuthLoginPage data={data} />
      break
    case '/auth/register':
      if (data?.kind === 'register') return <AuthRegisterPage data={data} />
      break
    case '/auth/forgot-password':
      if (data?.kind === 'forgot-password')
        return <AuthForgotPasswordPage data={data} />
      break
    case '/auth/reset-password':
      return <AuthResetPasswordPage />
    case '/auth/verify-email':
      return <AuthVerifyEmailPage />
    case '/auth/connect':
      if (data?.kind === 'connect') return <AuthConnectPage data={data} />
      break
    case '/setup':
      if (data?.kind === 'setup') return <SetupPage data={data} />
      break
    default:
      return <NotFoundPage showFooter={showShareFooter} />
  }
  return <StandaloneRouteFallback />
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
  // here and the page already on screen stays, with its state. Data read for
  // another account is never shown; a page read signed out stays when someone
  // signs in on it, as setup does.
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
  // goes, and is read again for whoever is signed in now. What queries read
  // for it goes too (`ForgetEndedSessions`), without clearing them here: new
  // roles for the same account keep the page, as before.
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
  const knownRoute = isKnownSpaRoute(normalizedPath)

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
      isDashboardPage(normalizedPath) &&
      !canOpen(session.user, normalizedPath)
    ) {
      router.replace(PROFILE_ITEM.href)
    }
  }, [isDashboard, normalizedPath, router, session, sessionStatus])

  useEffect(() => {
    document.title = activeData?.title ?? appearance.brand.name
  }, [appearance.brand.name, activeData?.title])

  useEffect(() => {
    if (!activeData?.redirectTo) return
    if (resolveSpaUrl(activeData.redirectTo)) {
      router.replace(activeData.redirectTo)
    } else {
      window.location.replace(activeData.redirectTo)
    }
  }, [activeData?.redirectTo, router])

  // The error stays until the page has been read again.
  function handleDataRetry() {
    invalidateRouteDataCache()
    revalidate()
  }

  const route: RouteProps = {
    path: normalizedPath,
    data: activeData?.page ?? null,
    showShareFooter: activeData?.showShareFooter ?? showShareFooter,
  }

  if (!knownRoute || activeData?.notFound) {
    return <NotFoundPage showFooter={route.showShareFooter} />
  }

  const waiting = !showsPage || Boolean(activeData?.redirectTo)

  if (isDashboard) {
    const shell = effectiveDashboardShell ?? {
      showFooter: initialBootstrap.showFooter,
      maxUploadSize: null,
      saved: null,
      features: { agents: false },
    }

    return (
      <Suspense fallback={<StandaloneRouteFallback />}>
        <DashboardShell {...shell}>
          <ErrorBoundary
            resetKey={`${accountKey}:${normalizedPath}`}
            fallback={(retry) => <DashboardErrorFallback onRetry={retry} />}
          >
            <Suspense fallback={<DashboardRouteFallback />}>
              {waiting ? (
                <DashboardRouteFallback />
              ) : (
                <DashboardRouteContent
                  {...route}
                  shell={shell}
                  userId={session?.user?.id}
                  activeError={activeError}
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
      <StandaloneRouteContent {...route} />
    </Suspense>
  )
}

function syncDocumentHead(head: SpaDocumentHead): void {
  const themeStyle = document.getElementById('theme-initializer')!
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

  document.body.classList.toggle(
    'font-sans',
    !head.customCss.includes('font-family')
  )

  const iconLink = document.querySelector('link[rel="icon"]')!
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
  initialBootstrap: SpaBootstrapPayload
}) {
  const [appearance, setAppearance] = useState<AppearanceDocument>(
    initialBootstrap.appearance
  )
  const [legacyTheme, setLegacyTheme] = useState<string>(
    initialBootstrap.legacyTheme
  )
  const [showShareFooter, setShowShareFooter] = useState<boolean>(
    initialBootstrap.showShareFooter
  )
  const [pages] = useState(() => createPageData(initialBootstrap))

  const handleShellUpdate = useCallback((update: SpaDataResponse) => {
    if (update.appearance) setAppearance(update.appearance)
    if (update.legacyTheme !== undefined) setLegacyTheme(update.legacyTheme)
    if (update.showShareFooter !== undefined)
      setShowShareFooter(update.showShareFooter)
    if (update.head) syncDocumentHead(update.head)
  }, [])

  // The page itself is read again by the refresh visit (see page-data.ts).
  const handleRefresh = useCallback(() => {
    invalidateRouteDataCache()
    void getSession()
  }, [])

  const handlePrefetch = useCallback(
    (url: URL) => {
      void preloadRouteChunk(url.pathname, 'prefetch')
      prefetchPage(url.pathname, url.search, pages.identity())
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
          <AuthProvider session={initialBootstrap.session}>
            <AppearanceProvider
              appearance={appearance}
              legacyTheme={legacyTheme}
            >
              <div className="flex-1">
                <ErrorBoundary
                  fallback={(retry) => <AppErrorFallback onRetry={retry} />}
                >
                  <Suspense fallback={<StandaloneRouteFallback />}>
                    <SpaRouterView
                      initialBootstrap={initialBootstrap}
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
