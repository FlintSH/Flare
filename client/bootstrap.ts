import type { FileType } from '@/types/components/file'
import type { ProfileClientProps } from '@/types/components/profile'
import type { BuildInfo } from '@/types/dto/updates'

import type { Session } from '@/lib/auth/server'
import type { FlareConfig } from '@/lib/config'
import { DEFAULT_APPEARANCE } from '@/lib/customization/defaults'
import type { AppearanceDocument } from '@/lib/customization/schema'
import type { FileGrouping, FileTimeline } from '@/lib/library/contract'
import type { ReturnDestination } from '@/lib/mcp/clients'
import type { InstanceFeatures } from '@/lib/navigation/places'
import type { SETTINGS_SECTIONS } from '@/lib/preferences/navigation'
import { isSpaPath } from '@/lib/router/context'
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
const CACHE_TTL_MS = 30_000

export interface DashboardShellData {
  showFooter: boolean
  maxUploadSize: number | null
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
  maxSize: number | null
  saved: SavedUploadSettings
  folder?: { id: string; name: string } | null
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
  path?: string
  search?: string
  title?: string
  appearance: AppearanceDocument
  legacyTheme: string
  recovery: boolean
  setupComplete?: boolean
  session?: Session | null
  showFooter?: boolean
  showShareFooter?: boolean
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

export interface SpaDataResponse {
  title?: string
  appearance?: AppearanceDocument
  legacyTheme?: string
  recovery?: boolean
  setupComplete?: boolean
  session?: Session | null
  showFooter?: boolean
  showShareFooter?: boolean
  dashboard?: DashboardShellData | null
  page?: SpaPageData | null
  redirectTo?: string
  notFound?: boolean
  head?: SpaDocumentHead
}

interface CacheEntry {
  data: SpaDataResponse
  fetchedAt: number
  expiresAt: number
}

interface InFlightRequest {
  promise: Promise<SpaDataResponse>
  /** Whether the answer goes into the cache: set once a prefetch asks. */
  keep: boolean
}

const routeDataCache = new Map<string, CacheEntry>()
const inFlightRequests = new Map<string, InFlightRequest>()

let cachedInitialBootstrap: SpaBootstrapPayload | null = null
let cacheGeneration = 0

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

export function normalizeSearch(search: string): string {
  if (!search || search === '?') return ''
  return search.startsWith('?') ? search : `?${search}`
}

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
  const normalized = normalizeSearch(search)
  if (SEARCH_SIGNIFICANT_PATHS.has(normalizedPath)) return normalized
  if (!normalized) return ''
  const recovery = new URLSearchParams(normalized).get('recovery')
  return recovery ? `?recovery=${encodeURIComponent(recovery)}` : ''
}

export function routeCacheKey(
  pathname: string,
  search: string,
  sessionIdentity = 'anon'
): string {
  return `${sessionIdentity}|${pathname}${routeDataSearch(pathname, search)}`
}

function defaultBootstrap(): SpaBootstrapPayload {
  return {
    appearance: DEFAULT_APPEARANCE,
    legacyTheme: 'system',
    recovery: false,
  }
}

/**
 * Reads the initial `<script id="__FLARE_BOOTSTRAP__" type="application/json">`
 * payload synchronously on startup so the first paint needs zero extra network
 * round-trips. The first visit shows it (see `client/page-data.ts`).
 */
export function readInitialBootstrap(): SpaBootstrapPayload {
  if (cachedInitialBootstrap) return cachedInitialBootstrap

  let parsed: Partial<SpaBootstrapPayload> | null = null
  if (typeof document !== 'undefined') {
    const element = document.getElementById(BOOTSTRAP_ELEMENT_ID)
    const raw = element instanceof HTMLScriptElement ? element.text : undefined
    if (raw) {
      try {
        parsed = JSON.parse(raw) as Partial<SpaBootstrapPayload>
      } catch {
        parsed = null
      }
    }
  }

  const bootstrap: SpaBootstrapPayload = {
    ...defaultBootstrap(),
    ...parsed,
    appearance: parsed?.appearance ?? DEFAULT_APPEARANCE,
    legacyTheme: parsed?.legacyTheme ?? 'system',
    recovery: parsed?.recovery ?? false,
  }

  cachedInitialBootstrap = bootstrap
  return bootstrap
}

/** A prefetched page still fresh enough to show, with when it was fetched. */
export function readCachedRoute(
  pathname: string,
  search: string,
  sessionIdentity = 'anon'
): { data: SpaDataResponse; fetchedAt: number } | null {
  const key = routeCacheKey(pathname, search, sessionIdentity)
  const entry = routeDataCache.get(key)
  if (!entry) return null
  if (Date.now() > entry.expiresAt) {
    routeDataCache.delete(key)
    return null
  }
  return { data: entry.data, fetchedAt: entry.fetchedAt }
}

export function getCachedRouteData(
  pathname: string,
  search: string,
  sessionIdentity = 'anon'
): SpaDataResponse | null {
  return readCachedRoute(pathname, search, sessionIdentity)?.data ?? null
}

export function invalidateRouteDataCache(): void {
  cacheGeneration += 1
  routeDataCache.clear()
  inFlightRequests.clear()
}

/**
 * Loads a page's data. A request already on its way for the same page is
 * shared unless `force` is set. With `keep` (the default, for prefetches)
 * the answer is cached for `CACHE_TTL_MS`; navigations and refreshes pass
 * `keep: false`.
 */
export async function fetchRouteData(
  pathname: string,
  search: string,
  options?: {
    force?: boolean
    keep?: boolean
    signal?: AbortSignal
    sessionIdentity?: string
  }
): Promise<SpaDataResponse> {
  const normalizedSearch = normalizeSearch(search)
  const sessionIdentity = options?.sessionIdentity ?? 'anon'
  const key = routeCacheKey(pathname, normalizedSearch, sessionIdentity)
  const generation = cacheGeneration
  const keep = options?.keep ?? true

  if (!options?.force) {
    const cached = getCachedRouteData(
      pathname,
      normalizedSearch,
      sessionIdentity
    )
    if (cached) return cached

    const existing = inFlightRequests.get(key)
    if (existing) {
      if (keep) existing.keep = true
      return existing.promise
    }
  }

  const params = new URLSearchParams({ path: pathname })
  if (normalizedSearch) params.set('search', normalizedSearch)

  const flight: InFlightRequest = { promise: Promise.resolve({}), keep }
  flight.promise = (async (): Promise<SpaDataResponse> => {
    const response = await fetch(`${SPA_DATA_ENDPOINT}?${params.toString()}`, {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      signal: options?.signal,
    })

    if (response.status === 404) {
      return { notFound: true }
    }

    const contentType = response.headers.get('content-type') ?? ''
    const isJson = contentType.includes('application/json')
    const payload = isJson ? ((await response.json()) as SpaDataResponse) : null

    if (response.status === 401) {
      return payload?.redirectTo ? payload : { redirectTo: '/auth/login' }
    }

    if (!response.ok) {
      throw new Error(`Failed to load route data (${response.status})`)
    }

    const result: SpaDataResponse = payload ?? {}
    if (
      flight.keep &&
      generation === cacheGeneration &&
      !result.redirectTo &&
      !result.notFound
    ) {
      const responseIdentity =
        result.session !== undefined
          ? sessionCacheIdentity(result.session)
          : sessionIdentity
      const fetchedAt = Date.now()
      routeDataCache.set(
        routeCacheKey(pathname, normalizedSearch, responseIdentity),
        {
          data: result,
          fetchedAt,
          expiresAt: fetchedAt + CACHE_TTL_MS,
        }
      )
    }
    return result
  })()

  if (!options?.force) {
    inFlightRequests.set(key, flight)
  }

  try {
    return await flight.promise
  } finally {
    if (inFlightRequests.get(key) === flight) {
      inFlightRequests.delete(key)
    }
  }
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

export function prefetchRouteData(
  href: string,
  sessionIdentity?: string
): void {
  if (typeof window === 'undefined') return
  try {
    const resolved = new URL(href, window.location.origin)
    if (resolved.origin !== window.location.origin) return
    if (!isSpaPath(resolved.pathname)) return
    void fetchRouteData(resolved.pathname, resolved.search, {
      sessionIdentity,
    }).catch(() => {})
  } catch {
    // Ignore malformed URLs during hover prefetch.
  }
}
