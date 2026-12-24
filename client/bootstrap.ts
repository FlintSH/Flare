import type { FileType } from '@/types/components/file'
import type { ProfileClientProps } from '@/types/components/profile'
import type { BuildInfo } from '@/types/dto/updates'

import type { Session } from '@/lib/auth/server'
import type { FlareConfig } from '@/lib/config'
import type { AppearanceDocument } from '@/lib/customization/schema'
import type { FileGrouping, FileTimeline } from '@/lib/library/contract'
import type { ReturnDestination } from '@/lib/mcp/clients'
import type { InstanceFeatures } from '@/lib/navigation/places'
import type { SETTINGS_SECTIONS } from '@/lib/preferences/navigation'
import type { SetupResumeStep } from '@/lib/setup/navigation'
import type { SavedUploadSettings } from '@/lib/uploads/saved-settings'

export const BOOTSTRAP_ELEMENT_ID = '__FLARE_BOOTSTRAP__'
export const SPA_DATA_ENDPOINT = '/_flare/data'

// A page fetched ahead of a click (a link someone reached for, or
// `router.prefetch`) is used for 30 seconds, as Next.js was set to do
// (`staleTimes.static: 30`): long enough to cover the click, short enough
// that its settings are never far behind. Pages loaded by a navigation or a
// refresh aren't kept: going to one again reads it again, as Next.js did for
// dynamic pages. Back and Forward reuse what their visit showed instead.
const PREFETCH_TTL_MS = 30_000

export interface DashboardShellData {
  showFooter: boolean
  maxUploadSize: number | null
  /** What a plain upload gets, which drop and paste say before they start. */
  saved: SavedUploadSettings | null
  features: InstanceFeatures
}

export interface LoginPageData {
  kind: 'login'
  agentWaiting: boolean
  registrationsEnabled: boolean
  disabledMessage: string
  oidcEnabled: boolean
  oidcButtonText: string
  oidcAutoRedirect: boolean
  recoveryEnabled: boolean
  errorCode?: string
}

export interface RegisterPageData {
  kind: 'register'
  mode: 'open' | 'invite' | 'open-invalid-invite' | 'closed-invalid-invite'
  verificationRequired: boolean
  invite?: string
  inviteRoles?: { id: string; name: string; color: string }[]
  inviterName?: string | null
  instanceName?: string
  notice?: string
  message?: string
}

export interface ForgotPasswordPageData {
  kind: 'forgot-password'
  recoveryEnabled: boolean | null
}

export interface ResetPasswordPageData {
  kind: 'reset-password'
  token?: string
}

export interface VerifyEmailPageData {
  kind: 'verify-email'
  token?: string
  signedIn?: boolean
}

export interface ConnectPageData {
  kind: 'connect'
  valid: boolean
  request?: string
  clientName?: string
  destination?: ReturnDestination
  account?: string
  available?: readonly string[] | null
  ceiling?: readonly string[]
}

export interface SetupPageData {
  kind: 'setup'
  documentationUrl: string
  /** Set once the instance exists: the step to continue from. */
  resumeStep?: SetupResumeStep
  initialEmailEnabled?: boolean
  initialEmailRecoveryEnabled?: boolean
}

export interface DashboardInitialLibrary {
  scope: string
  query: string
  groupBy: FileGrouping
  page: number
  limit: number
  timeline: FileTimeline
  pages: Record<string, FileType[]>
}

export interface DashboardFilesPageData {
  kind: 'dashboard'
  initialLibrary?: DashboardInitialLibrary
}

export interface UploadPageData {
  kind: 'upload'
  /** Maximum file size in bytes, or null when unlimited. */
  maxSize: number | null
  saved: SavedUploadSettings
  /** The folder a link to Upload names, when it is the account's. */
  folder?: { id: string; name: string } | null
  /** The tips to show while nothing is listed, unless the account hid them. */
  tips?: { createProfile: boolean; tools: boolean } | null
}

export interface PastePageData {
  kind: 'paste'
  saved: SavedUploadSettings
  owner: string
}

export interface LinksPageData {
  kind: 'urls'
}

export interface ProfilePageData extends ProfileClientProps {
  kind: 'profile'
}

export interface UsersPageData {
  kind: 'users'
  showInvites?: boolean
}

export interface RolesPageData {
  kind: 'roles'
}

export interface AuditPageData {
  kind: 'audit'
  initialPerson?: { id: string; name: string } | null
}

export interface SettingsPageData {
  kind: 'settings'
  initialConfig: FlareConfig
  initialSection: (typeof SETTINGS_SECTIONS)[number]
  buildInfo: BuildInfo
  recovery: boolean
  initialEveryoneCanInvite: boolean
  /** NEXTAUTH_URL without a trailing slash, or null when it is not set. */
  publicAddress: string | null
}

export type SpaPageData =
  | LoginPageData
  | RegisterPageData
  | ForgotPasswordPageData
  | ResetPasswordPageData
  | VerifyEmailPageData
  | ConnectPageData
  | SetupPageData
  | DashboardFilesPageData
  | UploadPageData
  | PastePageData
  | LinksPageData
  | ProfilePageData
  | UsersPageData
  | RolesPageData
  | AuditPageData
  | SettingsPageData

export interface SpaBootstrapPayload {
  title?: string
  appearance: AppearanceDocument
  legacyTheme: string
  setupComplete?: boolean
  session?: Session | null
  showFooter: boolean
  showShareFooter: boolean
  dashboard?: DashboardShellData | null
  page?: SpaPageData | null
  redirectTo?: string
  notFound?: boolean
}

export interface SpaDocumentHead {
  themeCss: string
  customCss: string
  favicon: { href: string; type: string }
}

export type SpaDataResponse = Partial<SpaBootstrapPayload> & {
  head?: SpaDocumentHead
}

interface Prefetch {
  at: number
  promise: Promise<SpaDataResponse>
  /** The answer, once it has arrived. */
  data?: SpaDataResponse
}

const prefetches = new Map<string, Prefetch>()

export function sessionCacheIdentity(
  session: Session | null | undefined
): string {
  if (!session?.user?.id) return 'anon'
  const roleIds = session.user.roles?.map((role) => role.id).join(',') ?? ''
  return `${session.user.id}:${roleIds}:${session.user.emailAccessRequired ? 1 : 0}`
}

const SEARCH_SIGNIFICANT_PATHS: ReadonlySet<string> = new Set([
  '/auth/login',
  '/auth/register',
  '/auth/reset-password',
  '/auth/verify-email',
  '/auth/connect',
  '/setup',
  '/dashboard/upload',
  '/dashboard/audit',
])

/**
 * Returns the search string that affects server-loaded page data for
 * `pathname`. Client-owned query params (such as Settings/Profile `?section=`
 * tabs or Dashboard `?file=` sheets) return `""` so shallow `history.pushState`
 * writes stay reactive in `useSearchParams()` without unloading mounted forms.
 */
export function routeDataSearch(pathname: string, search: string): string {
  const normalizedPath =
    pathname.length > 1 && pathname.endsWith('/')
      ? pathname.slice(0, -1)
      : pathname
  if (SEARCH_SIGNIFICANT_PATHS.has(normalizedPath)) return search
  const recovery = new URLSearchParams(search).get('recovery')
  return recovery ? `?recovery=${encodeURIComponent(recovery)}` : ''
}

function prefetchKey(
  pathname: string,
  search: string,
  sessionIdentity: string
): string {
  return `${sessionIdentity}|${pathname}${routeDataSearch(pathname, search)}`
}

/** The first page's data, which the server put in the document. */
export function readInitialBootstrap(): SpaBootstrapPayload {
  const element = document.getElementById(BOOTSTRAP_ELEMENT_ID)
  return JSON.parse((element as HTMLScriptElement).text)
}

export async function fetchPage(
  pathname: string,
  search: string
): Promise<SpaDataResponse> {
  const params = new URLSearchParams({ path: pathname })
  if (search) params.set('search', search)
  const response = await fetch(`${SPA_DATA_ENDPOINT}?${params}`)
  if (response.status === 404) return { notFound: true }
  if (!response.ok) {
    throw new Error(`Failed to load route data (${response.status})`)
  }
  return response.json()
}

/** Asks for a page ahead of a click, unless a recent answer is here. */
export function prefetchPage(
  pathname: string,
  search: string,
  sessionIdentity: string
): void {
  if (readPrefetch(pathname, search, sessionIdentity)) return
  const key = prefetchKey(pathname, search, sessionIdentity)
  const prefetch: Prefetch = {
    at: Date.now(),
    promise: fetchPage(pathname, search),
  }
  prefetches.set(key, prefetch)
  const forget = () => {
    if (prefetches.get(key) === prefetch) prefetches.delete(key)
  }
  prefetch.promise.then((data) => {
    if (
      data.redirectTo ||
      data.notFound ||
      sessionCacheIdentity(data.session) !== sessionIdentity
    ) {
      forget()
    } else {
      prefetch.data = data
    }
  }, forget)
}

/** A page prefetched in the last 30 seconds, answered or still on its way. */
export function readPrefetch(
  pathname: string,
  search: string,
  sessionIdentity: string
): Prefetch | undefined {
  const prefetch = prefetches.get(
    prefetchKey(pathname, search, sessionIdentity)
  )
  return prefetch && Date.now() - prefetch.at < PREFETCH_TTL_MS
    ? prefetch
    : undefined
}

export function invalidateRouteDataCache(): void {
  prefetches.clear()
}

export interface EarlyLoginState {
  email: string
  password: string
  submitted: boolean
  activeId?: 'email' | 'password'
  selectionStart?: number | null
  selectionEnd?: number | null
}

declare global {
  interface Window {
    __FLARE_EARLY_LOGIN__?: {
      email?: string
      password?: string
      submitted?: boolean
    }
  }
}

let pendingEarlyLogin: EarlyLoginState | null = null

/**
 * Capture any credentials typed or submitted on the server-rendered `/auth/login`
 * shell right before React mounts, then clear the temporary window handoff.
 */
export function captureEarlyLoginState(root: Element): void {
  if (typeof window === 'undefined') return
  const fromWindow = window.__FLARE_EARLY_LOGIN__
  if (fromWindow) {
    delete window.__FLARE_EARLY_LOGIN__
  }
  const emailInput = root.querySelector<HTMLInputElement>('input#email')
  const passwordInput = root.querySelector<HTMLInputElement>('input#password')
  const email = fromWindow?.email ?? emailInput?.value ?? ''
  const password = fromWindow?.password ?? passwordInput?.value ?? ''
  const submitted = Boolean(fromWindow?.submitted)
  const active = document.activeElement
  const activeId =
    active === emailInput
      ? 'email'
      : active === passwordInput
        ? 'password'
        : undefined
  const activeInput =
    activeId === 'email'
      ? emailInput
      : activeId === 'password'
        ? passwordInput
        : null

  if (!email && !password && !submitted && !activeId) {
    pendingEarlyLogin = null
    return
  }

  pendingEarlyLogin = {
    email,
    password,
    submitted,
    activeId,
    selectionStart: activeInput?.selectionStart ?? null,
    selectionEnd: activeInput?.selectionEnd ?? null,
  }
}

/** Read and immediately clear any early credentials captured before mount. */
export function consumeEarlyLoginState(): EarlyLoginState | null {
  const captured = pendingEarlyLogin
  pendingEarlyLogin = null
  return captured
}
