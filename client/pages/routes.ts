import { lazy } from 'react'

const loadDashboardShell = () => import('./dashboard-shell')
const loadDashboardFiles = () => import('./dashboard-files')
const loadDashboardUpload = () => import('./dashboard-upload')
const loadDashboardPaste = () => import('./dashboard-paste')
const loadDashboardUrls = () => import('./dashboard-urls')
const loadDashboardProfile = () => import('./dashboard-profile')
const loadDashboardUsers = () => import('./dashboard-users')
const loadDashboardRoles = () => import('./dashboard-roles')
const loadDashboardAudit = () => import('./dashboard-audit')
const loadDashboardSettings = () => import('./dashboard-settings')
const loadAuthLogin = () => import('./auth-login')
const loadAuthRegister = () => import('./auth-register')
const loadAuthForgotPassword = () => import('./auth-forgot-password')
const loadAuthResetPassword = () => import('./auth-reset-password')
const loadAuthVerifyEmail = () => import('./auth-verify-email')
const loadAuthConnect = () => import('./auth-connect')
const loadSetup = () => import('./setup')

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

export function normalizePathname(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith('/')) {
    return pathname.slice(0, -1)
  }
  return pathname
}

export function preloadRouteChunk(pathname: string): Promise<void> {
  const normalized = normalizePathname(pathname)
  const tasks: Promise<unknown>[] = []
  if (isDashboardPathname(normalized)) {
    tasks.push(loadDashboardShell().catch(() => {}))
  }
  const loader = CHUNK_LOADERS[normalized]
  if (loader) {
    tasks.push(loader().catch(() => {}))
  }
  return Promise.all(tasks).then(() => undefined)
}

export function isDashboardPathname(pathname: string): boolean {
  const normalized = normalizePathname(pathname)
  return normalized === '/dashboard' || normalized.startsWith('/dashboard/')
}

export function isKnownSpaRoute(pathname: string): boolean {
  const normalized = normalizePathname(pathname)
  return (
    normalized in CHUNK_LOADERS ||
    normalized === '/setup/email' ||
    normalized === '/dashboard/customize' ||
    normalized === '/dashboard/integrations' ||
    normalized === '/dashboard/upload-profiles'
  )
}
