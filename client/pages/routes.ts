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
const loadDashboardFiles = once(() => import('./dashboard-files'))
const loadDashboardUpload = once(() => import('./dashboard-upload'))
const loadDashboardPaste = once(() => import('./dashboard-paste'))
const loadDashboardUrls = once(() => import('./dashboard-urls'))
const loadDashboardProfile = once(() => import('./dashboard-profile'))
const loadDashboardUsers = once(() => import('./dashboard-users'))
const loadDashboardRoles = once(() => import('./dashboard-roles'))
const loadDashboardAudit = once(() => import('./dashboard-audit'))
const loadDashboardSettings = once(() => import('./dashboard-settings'))
const loadAuthLogin = once(() => import('./auth-login'))
const loadAuthRegister = once(() => import('./auth-register'))
const loadAuthForgotPassword = once(() => import('./auth-forgot-password'))
const loadAuthResetPassword = once(() => import('./auth-reset-password'))
const loadAuthVerifyEmail = once(() => import('./auth-verify-email'))
const loadAuthConnect = once(() => import('./auth-connect'))
const loadSetup = once(() => import('./setup'))

export const DashboardShell = lazy(loadDashboardShell)
export const DashboardFilesPage = lazy(loadDashboardFiles)
export const DashboardUploadPage = lazy(loadDashboardUpload)
export const DashboardPastePage = lazy(loadDashboardPaste)
export const DashboardUrlsPage = lazy(loadDashboardUrls)
export const DashboardProfilePage = lazy(loadDashboardProfile)
export const DashboardUsersPage = lazy(loadDashboardUsers)
export const DashboardRolesPage = lazy(loadDashboardRoles)
export const DashboardAuditPage = lazy(loadDashboardAudit)
export const DashboardSettingsPage = lazy(loadDashboardSettings)

export const AuthLoginPage = lazy(loadAuthLogin)
export const AuthRegisterPage = lazy(loadAuthRegister)
export const AuthForgotPasswordPage = lazy(loadAuthForgotPassword)
export const AuthResetPasswordPage = lazy(loadAuthResetPassword)
export const AuthVerifyEmailPage = lazy(loadAuthVerifyEmail)
export const AuthConnectPage = lazy(loadAuthConnect)
export const SetupPage = lazy(loadSetup)

const CHUNK_LOADERS: Record<string, () => Promise<unknown>> = {
  '/dashboard': loadDashboardFiles,
  '/dashboard/upload': loadDashboardUpload,
  '/dashboard/paste': loadDashboardPaste,
  '/dashboard/urls': loadDashboardUrls,
  '/dashboard/profile': loadDashboardProfile,
  '/dashboard/users': loadDashboardUsers,
  '/dashboard/roles': loadDashboardRoles,
  '/dashboard/audit': loadDashboardAudit,
  '/dashboard/settings': loadDashboardSettings,
  '/auth/login': loadAuthLogin,
  '/auth/register': loadAuthRegister,
  '/auth/forgot-password': loadAuthForgotPassword,
  '/auth/reset-password': loadAuthResetPassword,
  '/auth/verify-email': loadAuthVerifyEmail,
  '/auth/connect': loadAuthConnect,
  '/setup': loadSetup,
}

export function preloadRouteChunk(
  pathname: string,
  intent: 'prefetch' | 'visit'
): Promise<void> {
  const normalized = normalizePathname(pathname)
  const tasks: Promise<unknown>[] = []
  if (isDashboardPathname(normalized)) {
    tasks.push(loadDashboardShell().catch(() => {}))
  }
  const loader = CHUNK_LOADERS[normalized]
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
  const normalized = normalizePathname(pathname)
  return normalized in CHUNK_LOADERS
}
