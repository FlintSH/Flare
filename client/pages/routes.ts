import { type ComponentType, type LazyExoticComponent, lazy } from 'react'

import type {
  AuditPageData,
  ConnectPageData,
  DashboardFilesPageData,
  ForgotPasswordPageData,
  LoginPageData,
  PastePageData,
  ProfilePageData,
  RegisterPageData,
  ResetPasswordPageData,
  SettingsPageData,
  SetupPageData,
  UploadPageData,
  UsersPageData,
  VerifyEmailPageData,
} from '../bootstrap'
import type { DashboardShellProps } from './dashboard-shell'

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

export const DashboardShell: LazyExoticComponent<
  ComponentType<DashboardShellProps>
> = lazy(loadDashboardShell)
export const DashboardFilesPage: LazyExoticComponent<
  ComponentType<{ data?: DashboardFilesPageData | null }>
> = lazy(loadDashboardFiles)
export const DashboardUploadPage: LazyExoticComponent<
  ComponentType<{ data: UploadPageData }>
> = lazy(loadDashboardUpload)
export const DashboardPastePage: LazyExoticComponent<
  ComponentType<{ data: PastePageData }>
> = lazy(loadDashboardPaste)
export const DashboardUrlsPage: LazyExoticComponent<ComponentType> =
  lazy(loadDashboardUrls)
export const DashboardProfilePage: LazyExoticComponent<
  ComponentType<{ data: ProfilePageData }>
> = lazy(loadDashboardProfile)
export const DashboardUsersPage: LazyExoticComponent<
  ComponentType<{ data?: UsersPageData | null }>
> = lazy(loadDashboardUsers)
export const DashboardRolesPage: LazyExoticComponent<ComponentType> =
  lazy(loadDashboardRoles)
export const DashboardAuditPage: LazyExoticComponent<
  ComponentType<{ data?: AuditPageData | null }>
> = lazy(loadDashboardAudit)
export const DashboardSettingsPage: LazyExoticComponent<
  ComponentType<{ data: SettingsPageData }>
> = lazy(loadDashboardSettings)

export const AuthLoginPage: LazyExoticComponent<
  ComponentType<{ data: LoginPageData }>
> = lazy(loadAuthLogin)
export const AuthRegisterPage: LazyExoticComponent<
  ComponentType<{ data: RegisterPageData }>
> = lazy(loadAuthRegister)
export const AuthForgotPasswordPage: LazyExoticComponent<
  ComponentType<{ data?: ForgotPasswordPageData | null }>
> = lazy(loadAuthForgotPassword)
export const AuthResetPasswordPage: LazyExoticComponent<
  ComponentType<{ data?: ResetPasswordPageData | null }>
> = lazy(loadAuthResetPassword)
export const AuthVerifyEmailPage: LazyExoticComponent<
  ComponentType<{ data?: VerifyEmailPageData | null }>
> = lazy(loadAuthVerifyEmail)
export const AuthConnectPage: LazyExoticComponent<
  ComponentType<{ data: ConnectPageData }>
> = lazy(loadAuthConnect)
export const SetupPage: LazyExoticComponent<
  ComponentType<{ data: SetupPageData }>
> = lazy(loadSetup)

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

const STATIC_ROUTE_TITLES: Record<string, string> = {
  '/auth/forgot-password': 'Reset your password · Flare',
  '/auth/reset-password': 'Choose a new password · Flare',
  '/auth/verify-email': 'Confirm your email · Flare',
  '/auth/connect': 'Connect an agent · Flare',
}

export function resolveDocumentTitle(
  pathname: string,
  brandName: string,
  serverTitle?: string
): string {
  if (serverTitle) return serverTitle
  const normalized = normalizePathname(pathname)
  return STATIC_ROUTE_TITLES[normalized] ?? (brandName || 'Flare')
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
