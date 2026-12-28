import { lazy } from 'react'

import { normalizePathname } from '@/lib/router/address'

// Even for loaded code import() answers a task later, and React draws a
// skeleton in that time. A promise that is kept answers at once.
function once<T>(load: () => Promise<T>): () => Promise<T> {
  let loading: Promise<T> | undefined
  return () =>
    (loading ??= load().catch((error) => {
      loading = undefined
      throw error
    }))
}

const loadDashboardShell = once(() => import('./dashboard-shell'))
const routes = {
  '/dashboard': once(() => import('./dashboard-files')),
  '/dashboard/upload': once(() => import('./dashboard-upload')),
  '/dashboard/paste': once(() => import('./dashboard-paste')),
  '/dashboard/urls': once(() => import('./dashboard-urls')),
  '/dashboard/profile': once(() => import('./dashboard-profile')),
  '/dashboard/users': once(() => import('./dashboard-users')),
  '/dashboard/roles': once(() => import('./dashboard-roles')),
  '/dashboard/audit': once(() => import('./dashboard-audit')),
  '/dashboard/settings': once(() => import('./dashboard-settings')),
  '/auth/login': once(() => import('./auth-login')),
  '/auth/register': once(() => import('./auth-register')),
  '/auth/forgot-password': once(() => import('./auth-forgot-password')),
  '/auth/reset-password': once(() => import('./auth-reset-password')),
  '/auth/verify-email': once(() => import('./auth-verify-email')),
  '/auth/connect': once(() => import('./auth-connect')),
  '/setup': once(() => import('./setup')),
}

export const DashboardShell = lazy(loadDashboardShell)
export const DashboardFilesPage = lazy(routes['/dashboard'])
export const DashboardUploadPage = lazy(routes['/dashboard/upload'])
export const DashboardPastePage = lazy(routes['/dashboard/paste'])
export const DashboardUrlsPage = lazy(routes['/dashboard/urls'])
export const DashboardProfilePage = lazy(routes['/dashboard/profile'])
export const DashboardUsersPage = lazy(routes['/dashboard/users'])
export const DashboardRolesPage = lazy(routes['/dashboard/roles'])
export const DashboardAuditPage = lazy(routes['/dashboard/audit'])
export const DashboardSettingsPage = lazy(routes['/dashboard/settings'])

export const AuthLoginPage = lazy(routes['/auth/login'])
export const AuthRegisterPage = lazy(routes['/auth/register'])
export const AuthForgotPasswordPage = lazy(routes['/auth/forgot-password'])
export const AuthResetPasswordPage = lazy(routes['/auth/reset-password'])
export const AuthVerifyEmailPage = lazy(routes['/auth/verify-email'])
export const AuthConnectPage = lazy(routes['/auth/connect'])
export const SetupPage = lazy(routes['/setup'])

// A visit can ask for any path. Keep each page's exact props above.
const loaders: Partial<Record<string, () => Promise<unknown>>> = routes

export function preloadRouteChunk(
  pathname: string,
  intent: 'prefetch' | 'visit'
): Promise<void> {
  const normalized = normalizePathname(pathname)
  const tasks: Promise<unknown>[] = []
  if (isDashboardPathname(normalized)) {
    tasks.push(loadDashboardShell().catch(() => {}))
  }
  const loader = loaders[normalized]
  if (loader) {
    tasks.push(loader().catch(() => {}))
  }
  // Only a visit needs the editor. Start it alongside the form, but let
  // the form appear while it downloads. React handles errors on render.
  if (intent === 'visit' && normalized === '/dashboard/paste') {
    void import('@/components/paste/paste-editor').catch(() => {})
  }
  return Promise.all(tasks).then(() => undefined)
}

export function isDashboardPathname(pathname: string): boolean {
  const normalized = normalizePathname(pathname)
  return normalized === '/dashboard' || normalized.startsWith('/dashboard/')
}

export function isKnownSpaRoute(pathname: string): boolean {
  return normalizePathname(pathname) in routes
}
