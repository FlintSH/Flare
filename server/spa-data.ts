import type {
  DashboardInitialLibrary,
  DashboardShellData,
  SpaBootstrapPayload,
  SpaDocumentHead,
  SpaPageData,
} from '@/client/bootstrap'
import { normalizeShellConfig, resolveFaviconLink } from '@/server/html/shell'

import { filtersFromAddress } from '@/components/audit/audit-filters'
import {
  type DashboardPage,
  PROFILE_ITEM,
  canOpen,
  canSeeInvites,
} from '@/components/dashboard/navigation'
import { initialThemeStyles } from '@/components/theme/initial-theme-styles'

import { type Session, getRequestSession } from '@/lib/auth/server'
import { SIGN_IN_PATH, isLocalSignIn } from '@/lib/auth/sign-in'
import { getConfig, getConfigOrDefaults } from '@/lib/config'
import { maxUploadLimitBytes } from '@/lib/config/limits'
import { isOidcProviderConfigured } from '@/lib/config/oidc'
import { redactSettings } from '@/lib/config/views'
import { customStylesheet } from '@/lib/customization/custom-code'
import { DEFAULT_APPEARANCE } from '@/lib/customization/defaults'
import { isAppearanceRecovery } from '@/lib/customization/recovery'
import { RECOVERY_PATHS } from '@/lib/customization/recovery-request'
import { showsShareFooter } from '@/lib/customization/sharing'
import { prisma } from '@/lib/database/prisma'
import { getDocumentationUrl } from '@/lib/documentation'
import { getEmailCapabilities, getEmailConfig } from '@/lib/email/config'
import { isEnforcedVerificationMode } from '@/lib/email/policy'
import { readPersonalEmbed } from '@/lib/embeds/schema'
import { fileListPage } from '@/lib/files/list'
import { fileTimeline } from '@/lib/files/timeline'
import { API_SCOPES, MCP_SCOPE } from '@/lib/integrations/bearer-routes'
import { INVITE_LINK_MESSAGES } from '@/lib/invites/policy'
import { everyoneCanInvite, inspectInvite } from '@/lib/invites/service'
import {
  folderDestination,
  listQuery,
  readLibraryFilters,
  timelineWindow,
} from '@/lib/library/contract'
import { TIMELINE_PAGE_SIZE } from '@/lib/library/timeline-layout'
import { scopeAvailable } from '@/lib/mcp/catalog'
import { returnDestination, shownClientName } from '@/lib/mcp/clients'
import { administrationOn, mcpEnabled } from '@/lib/mcp/settings'
import { readConsentRequest } from '@/lib/oauth/authorize'
import { PENDING_COOKIE } from '@/lib/oauth/constants'
import { allows } from '@/lib/permissions/actions'
import { type Permission, hasPermission } from '@/lib/permissions/catalog'
import {
  PROFILE_SECTIONS,
  PROFILE_SECTION_ALIASES,
  SETTINGS_SECTIONS,
  SETTINGS_SECTION_ALIASES,
  readPreferenceSection,
} from '@/lib/preferences/navigation'
import { getBuildInfo } from '@/lib/releases'
import { parseCookieHeader } from '@/lib/runtime/request-scope'
import { publicOrigin } from '@/lib/security/public-origin'
import {
  SETUP_PATH,
  getSetupResumePath,
  getSetupSignInPath,
  getSetupStep,
} from '@/lib/setup/navigation'
import { isSetupComplete, pageSetupStatus } from '@/lib/setup/status'
import { storageQuotaBytes } from '@/lib/uploads/capacity'
import { ownFolder, savedUploadSettings } from '@/lib/uploads/saved-settings'
import { findUserSummary } from '@/lib/users/admin'
import { hiddenTips } from '@/lib/users/tips'
import { bytesToMB, formatFileSize } from '@/lib/utils'

export interface SpaBootstrap extends SpaBootstrapPayload {
  path: string
  search: string
  recovery: boolean
  description?: string
  robots?: string
  referrer?: string
  head?: SpaDocumentHead
}

function normalizeSearchString(search: string): string {
  if (!search || search === '?') return ''
  return search.startsWith('?') ? search : `?${search}`
}

function normalizePath(pathname: string): string {
  if (!pathname) return '/'
  if (pathname.length > 1 && pathname.endsWith('/')) {
    return pathname.slice(0, -1)
  }
  return pathname
}

const DASHBOARD_PAGES = new Set<DashboardPage>([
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

function isDashboardPage(pathname: string): pathname is DashboardPage {
  return DASHBOARD_PAGES.has(pathname as DashboardPage)
}

const INITIAL_LIBRARY_TARGET_FILES = 16
const INITIAL_LIBRARY_MAX_BUCKETS = 2

async function loadInitialDashboardLibrary(
  request: Request,
  userId: string,
  sessionId: string | undefined,
  searchParams: URLSearchParams
): Promise<DashboardInitialLibrary | undefined> {
  if (!sessionId) return undefined
  // Only prefetch on initial HTML document loads of `/dashboard`, never on
  // client-side `/_flare/data` navigations.
  let requestPathname: string
  try {
    requestPathname = normalizePath(new URL(request.url).pathname)
  } catch {
    return undefined
  }
  if (requestPathname !== '/dashboard') return undefined

  const filters = readLibraryFilters(searchParams)
  // Keep initial HTML TTFB fast: skip search queries and deep legacy page offsets.
  if (filters.search || filters.page !== 1) return undefined

  try {
    const query = listQuery(filters)
    const timelineParams = new URLSearchParams(query)
    timelineParams.set('groupBy', filters.groupBy)
    timelineParams.set('timezone', 'UTC')

    const timeline = await fileTimeline(userId, timelineParams)
    const pages: DashboardInitialLibrary['pages'] = {}

    if (timeline.total > 0 && timeline.buckets.length > 0) {
      const bucketsToLoad = []
      let covered = 0
      for (const bucket of timeline.buckets) {
        if (bucketsToLoad.length >= INITIAL_LIBRARY_MAX_BUCKETS) break
        bucketsToLoad.push(bucket)
        covered += Math.min(bucket.count, TIMELINE_PAGE_SIZE)
        if (covered >= INITIAL_LIBRARY_TARGET_FILES) break
      }

      const loaded = await Promise.all(
        bucketsToLoad.map(async (bucket) => {
          const window = timelineWindow(
            filters,
            timeline,
            bucket,
            1,
            TIMELINE_PAGE_SIZE
          )
          const { files } = await fileListPage(userId, window.query)
          return [
            `${bucket.key}:1`,
            files.map((file) => ({
              id: file.id,
              name: file.name,
              urlPath: file.urlPath,
              mimeType: file.mimeType,
              visibility: file.visibility,
              hasPassword: file.hasPassword,
              size: file.size,
              uploadedAt: file.uploadedAt.toISOString(),
              views: file.views,
              downloads: file.downloads,
              expiresAt: file.expiresAt ? file.expiresAt.toISOString() : null,
              expiryAction: file.expiryAction,
              folderId: file.folderId,
              tags: file.tags,
            })),
          ] as const
        })
      )
      for (const [key, files] of loaded) {
        pages[key] = files
      }
    }

    return {
      scope: JSON.stringify([userId, sessionId]),
      query: query.toString(),
      groupBy: filters.groupBy,
      page: filters.page,
      limit: filters.limit,
      timeline,
      pages,
    }
  } catch {
    return undefined
  }
}

function singleParam(
  searchParams: URLSearchParams,
  name: string
): string | string[] | undefined {
  const values = searchParams.getAll(name)
  if (values.length === 0) return undefined
  return values.length === 1 ? values[0] : values
}

function pageSessionRedirect(
  session: Session | null | undefined
): string | null {
  if (session?.user?.emailAccessRequired) return '/auth/verify-email'
  if (!session?.user) return SIGN_IN_PATH
  return null
}

/**
 * Loads the server-side bootstrap state for any SPA route (`/dashboard/*`,
 * `/auth/*`, `/setup`, plus legacy redirect paths). Used both when rendering
 * the initial HTML shell and by the internal `/_flare/data` navigation endpoint.
 */
export async function loadSpaBootstrap(
  request: Request,
  rawPathname: string,
  rawSearch: string
): Promise<SpaBootstrap> {
  const pathname = normalizePath(rawPathname)
  const normalizedSearch = normalizeSearchString(rawSearch)
  const searchParams = new URLSearchParams(
    normalizedSearch.startsWith('?')
      ? normalizedSearch.slice(1)
      : normalizedSearch
  )

  // While the database can't say who is signed in, the sign-in pages still
  // render. Any other page fails instead of sending a signed-in person there.
  const needsSession =
    !pathname.startsWith('/auth/') || pathname === '/auth/connect'

  const [config, headerRecovery, setupComplete, session] = await Promise.all([
    getConfigOrDefaults(),
    isAppearanceRecovery(),
    pageSetupStatus(),
    getRequestSession(request).catch((error: unknown) => {
      if (needsSession) throw error
      return undefined
    }),
  ])

  const queryRecovery =
    RECOVERY_PATHS.includes(pathname) &&
    singleParam(searchParams, 'recovery') === '1' &&
    Boolean(session?.user) &&
    !session?.user?.emailAccessRequired &&
    hasPermission(session?.user, 'appearance.manage')
  const recovery = headerRecovery || queryRecovery

  const appearance = recovery
    ? {
        ...DEFAULT_APPEARANCE,
        theme: { ...DEFAULT_APPEARANCE.theme, enabled: true },
      }
    : config.settings.customization.published

  let isSpaDataRequest = false
  try {
    isSpaDataRequest =
      normalizePath(new URL(request.url).pathname) === '/_flare/data'
  } catch {
    isSpaDataRequest = false
  }

  let head: SpaDocumentHead | undefined
  if (isSpaDataRequest) {
    const normalized = normalizeShellConfig(config)
    head = {
      themeCss: initialThemeStyles(normalized, recovery),
      customCss: recovery
        ? ''
        : customStylesheet(normalized.settings.advanced.customCSS),
      favicon: resolveFaviconLink(normalized),
    }
  }

  const base: SpaBootstrap = {
    path: pathname,
    search: normalizedSearch,
    title: config.settings.customization.published.brand.name,
    description: config.settings.customization.published.brand.tagline,
    appearance,
    legacyTheme: config.settings.appearance.theme,
    recovery,
    setupComplete,
    session,
    showFooter: config.settings.general.credits.showFooter,
    showShareFooter: showsShareFooter(
      config.settings.customization.published,
      config.settings.general.credits.showFooter
    ),
    ...(head ? { head } : {}),
  }

  // Pure redirect aliases
  if (pathname === '/setup/email') {
    return { ...base, redirectTo: getSetupResumePath('email') }
  }

  if (pathname === '/dashboard/customize') {
    const authRedirect = pageSessionRedirect(session)
    if (authRedirect) return { ...base, redirectTo: authRedirect }
    if (!hasPermission(session!.user, 'appearance.manage')) {
      return { ...base, redirectTo: '/dashboard/profile?section=account' }
    }
    const recoverySuffix =
      singleParam(searchParams, 'recovery') === '1' ? '&recovery=1' : ''
    return {
      ...base,
      redirectTo: `/dashboard/settings?section=appearance${recoverySuffix}`,
    }
  }

  if (pathname === '/dashboard/integrations') {
    const authRedirect = pageSessionRedirect(session)
    if (authRedirect) return { ...base, redirectTo: authRedirect }
    return { ...base, redirectTo: '/dashboard/profile?section=integrations' }
  }

  if (pathname === '/dashboard/upload-profiles') {
    const authRedirect = pageSessionRedirect(session)
    if (authRedirect) return { ...base, redirectTo: authRedirect }
    return {
      ...base,
      redirectTo: '/dashboard/profile?section=uploads#upload-profiles',
    }
  }

  // Auth & setup routes
  if (pathname === '/setup') {
    const documentationUrl = getDocumentationUrl(
      getBuildInfo(),
      'admin/setup.html'
    )
    if (!(await isSetupComplete())) {
      return {
        ...base,
        page: { kind: 'setup', documentationUrl },
      }
    }
    const rawStep = singleParam(searchParams, 'step')
    const step = typeof rawStep === 'string' ? rawStep : undefined
    if (!session?.user?.id) {
      return { ...base, redirectTo: getSetupSignInPath(step) }
    }
    if (!hasPermission(session.user, 'administrator')) {
      return { ...base, redirectTo: '/dashboard' }
    }
    const email = await getEmailConfig()
    return {
      ...base,
      page: {
        kind: 'setup',
        documentationUrl,
        resumeStep: getSetupStep(step),
        initialEmailEnabled: email.enabled,
        initialEmailRecoveryEnabled: email.enabled && email.recovery.enabled,
      },
    }
  }

  if (pathname === '/auth/login') {
    if (setupComplete === false) return { ...base, redirectTo: SETUP_PATH }
    const [fullConfig, recoveryEnabled] = await Promise.all([
      getConfig(),
      getEmailCapabilities().then(
        (email) => email.recoveryEnabled,
        () => false
      ),
    ])
    const cookies = parseCookieHeader(request.headers.get('cookie'))
    const agentWaiting = cookies.get(PENDING_COOKIE) === '1'
    const oidc = fullConfig.settings.general.oidc
    const oidcConfigured = isOidcProviderConfigured(oidc)
    const localParam = searchParams.get('local') ?? undefined
    const errorCode = searchParams.get('error') ?? undefined
    const oidcAutoRedirect =
      oidcConfigured && oidc.enforceSso && !isLocalSignIn({ local: localParam })

    return {
      ...base,
      referrer: 'no-referrer',
      page: {
        kind: 'login',
        agentWaiting,
        registrationsEnabled: fullConfig.settings.general.registrations.enabled,
        disabledMessage:
          fullConfig.settings.general.registrations.disabledMessage,
        oidcEnabled: oidcConfigured,
        oidcButtonText: oidc.buttonText,
        oidcAutoRedirect,
        recoveryEnabled,
        errorCode,
      },
    }
  }

  if (pathname === '/auth/register') {
    if (setupComplete === false) return { ...base, redirectTo: SETUP_PATH }
    const [fullConfig, verificationRequired] = await Promise.all([
      getConfig(),
      getEmailCapabilities().then(
        (email) => isEnforcedVerificationMode(email.verificationMode),
        () => false
      ),
    ])
    const open = fullConfig.settings.general.registrations.enabled
    const invite = searchParams.has('invite')
      ? (searchParams.get('invite') ?? '')
      : undefined
    const meta = {
      robots: 'noindex, nofollow',
      referrer: 'no-referrer',
    }

    if (invite === undefined) {
      if (!open) return { ...base, ...meta, notFound: true }
      return {
        ...base,
        ...meta,
        page: {
          kind: 'register',
          mode: 'open',
          verificationRequired,
        },
      }
    }

    const inspected = await inspectInvite(invite)
    const instanceName = fullConfig.settings.customization.published.brand.name
    if (inspected.status === 'active') {
      return {
        ...base,
        ...meta,
        page: {
          kind: 'register',
          mode: 'invite',
          verificationRequired,
          invite,
          inviteRoles: inspected.roles,
          inviterName: inspected.inviterName,
          instanceName,
        },
      }
    }

    const message = INVITE_LINK_MESSAGES[inspected.status]
    if (open) {
      return {
        ...base,
        ...meta,
        page: {
          kind: 'register',
          mode: 'open-invalid-invite',
          verificationRequired,
          message,
          notice: `${message} You can still create an account without it.`,
        },
      }
    }

    return {
      ...base,
      ...meta,
      page: {
        kind: 'register',
        mode: 'closed-invalid-invite',
        verificationRequired,
        message,
      },
    }
  }

  if (pathname === '/auth/forgot-password') {
    const recoveryEnabled = await getEmailCapabilities().then(
      (email) => email.recoveryEnabled,
      () => null
    )
    return {
      ...base,
      title: `Reset your password · ${base.title}`,
      robots: 'noindex, nofollow',
      referrer: 'no-referrer',
      page: {
        kind: 'forgot-password',
        recoveryEnabled,
      },
    }
  }

  if (pathname === '/auth/reset-password') {
    const token = searchParams.get('token') || undefined
    return {
      ...base,
      title: `Choose a new password · ${base.title}`,
      robots: 'noindex, nofollow',
      referrer: 'no-referrer',
      page: {
        kind: 'reset-password',
        token,
      },
    }
  }

  if (pathname === '/auth/verify-email') {
    const token = searchParams.get('token') || undefined
    return {
      ...base,
      title: `Confirm your email · ${base.title}`,
      robots: 'noindex, nofollow',
      referrer: 'no-referrer',
      page: {
        kind: 'verify-email',
        token,
        signedIn: Boolean(session?.user),
      },
    }
  }

  if (pathname === '/auth/connect') {
    const meta = {
      title: `Connect an agent · ${base.title}`,
      robots: 'noindex, nofollow',
      referrer: 'no-referrer',
    }
    if (!(await mcpEnabled())) return { ...base, ...meta, notFound: true }
    const authRedirect = pageSessionRedirect(session)
    if (authRedirect) return { ...base, ...meta, redirectTo: authRedirect }

    const activeUser = session!.user
    const requestBlob = searchParams.get('request')
    const signed = requestBlob ? readConsentRequest(requestBlob) : null
    const consent = signed?.userId === activeUser.id ? signed : null
    const destination = consent ? returnDestination(consent.redirectUri) : null

    if (!requestBlob || !consent || !destination) {
      return {
        ...base,
        ...meta,
        page: { kind: 'connect', valid: false },
      }
    }

    const can = (permission: Permission) =>
      hasPermission(activeUser, permission)
    const allowed = can('tokens.manage')
    const administration = allowed && (await administrationOn())
    const available = allowed
      ? API_SCOPES.filter(
          (scope) =>
            scope !== MCP_SCOPE &&
            scopeAvailable(scope, can, true, administration)
        )
      : null

    return {
      ...base,
      ...meta,
      page: {
        kind: 'connect',
        valid: true,
        request: requestBlob,
        clientName: shownClientName(consent.clientName),
        destination,
        account: activeUser.name,
        available,
        ceiling: consent.scopeCeiling,
      },
    }
  }

  // Dashboard routes
  if (isDashboardPage(pathname)) {
    const authRedirect = pageSessionRedirect(session)
    if (authRedirect) return { ...base, redirectTo: authRedirect }

    const activeUser = session!.user
    if (!canOpen(activeUser, pathname)) {
      return { ...base, redirectTo: PROFILE_ITEM.href }
    }

    const fullConfig = await getConfig()
    const maxSizeBytes = maxUploadLimitBytes(fullConfig)
    const savedForShell = hasPermission(activeUser, 'files.upload')
      ? await savedUploadSettings(activeUser.id)
      : null

    const dashboard: DashboardShellData = {
      showFooter: fullConfig.settings.general.credits.showFooter,
      maxUploadSize: maxSizeBytes,
      saved: savedForShell,
      features: { agents: fullConfig.settings.general.mcp.enabled },
    }

    let page: SpaPageData

    switch (pathname) {
      case '/dashboard': {
        const initialLibrary = await loadInitialDashboardLibrary(
          request,
          activeUser.id,
          activeUser.sessionId,
          searchParams
        )
        page = initialLibrary
          ? { kind: 'dashboard', initialLibrary }
          : { kind: 'dashboard' }
        break
      }

      case '/dashboard/urls':
        page = { kind: 'urls' }
        break

      case '/dashboard/roles':
        page = { kind: 'roles' }
        break

      case '/dashboard/users':
        page = { kind: 'users', showInvites: canSeeInvites(activeUser) }
        break

      case '/dashboard/paste': {
        const saved =
          savedForShell ?? (await savedUploadSettings(activeUser.id))
        if (!saved) return { ...base, dashboard, redirectTo: SIGN_IN_PATH }
        page = { kind: 'paste', saved, owner: activeUser.id }
        break
      }

      case '/dashboard/upload': {
        const requestedFolder = searchParams.get('folder')
        const [saved, folder, hidden] = await Promise.all([
          savedForShell
            ? Promise.resolve(savedForShell)
            : savedUploadSettings(activeUser.id),
          ownFolder(activeUser.id, folderDestination(requestedFolder)),
          hiddenTips(activeUser.id),
        ])
        if (!saved) return { ...base, dashboard, redirectTo: SIGN_IN_PATH }
        const tips = {
          createProfile:
            hasPermission(activeUser, 'uploadProfiles.manage') &&
            !saved.has.profiles,
          tools: allows(activeUser, 'uploaderTools'),
        }
        page = {
          kind: 'upload',
          maxSize: maxSizeBytes,
          saved,
          folder,
          tips:
            !hidden.includes('upload') && (tips.createProfile || tips.tools)
              ? tips
              : null,
        }
        break
      }

      case '/dashboard/audit': {
        const { actorId } = filtersFromAddress((name) => searchParams.get(name))
        const person =
          actorId && hasPermission(activeUser, 'users.read')
            ? await findUserSummary({ id: actorId }).catch(() => null)
            : null
        page = {
          kind: 'audit',
          initialPerson: person?.name
            ? { id: person.id, name: person.name }
            : null,
        }
        break
      }

      case '/dashboard/settings': {
        const inviteAccess = await everyoneCanInvite()
        page = {
          kind: 'settings',
          initialConfig: redactSettings(fullConfig),
          initialSection: readPreferenceSection(
            singleParam(searchParams, 'section'),
            SETTINGS_SECTIONS,
            'general',
            SETTINGS_SECTION_ALIASES
          ),
          buildInfo: getBuildInfo(),
          recovery,
          initialEveryoneCanInvite: inviteAccess,
          publicAddress: publicOrigin()?.href.replace(/\/+$/, '') ?? null,
        }
        break
      }

      case '/dashboard/profile': {
        const initialSection = readPreferenceSection(
          singleParam(searchParams, 'section'),
          PROFILE_SECTIONS,
          'account',
          PROFILE_SECTION_ALIASES
        )
        const invitesInUsers =
          canOpen(activeUser, '/dashboard/users') && canSeeInvites(activeUser)
        if (invitesInUsers && initialSection === 'invites') {
          const newInvite =
            singleParam(searchParams, 'new') === 'invite' ? '&new=invite' : ''
          return {
            ...base,
            dashboard,
            redirectTo: `/dashboard/users?tab=invites${newInvite}`,
          }
        }

        const user = await prisma.user.findUnique({
          where: { id: activeUser.id },
          select: {
            id: true,
            name: true,
            email: true,
            image: true,
            storageUsed: true,
            preferences: true,
            randomizeFileUrls: true,
            defaultFileExpirationAction: true,
            defaultFileExpiration: true,
            urlId: true,
            vanityId: true,
            _count: {
              select: { files: true, shortenedUrls: true },
            },
          },
        })
        if (!user) return { ...base, dashboard, redirectTo: SIGN_IN_PATH }

        const saved = hasPermission(activeUser, 'uploadProfiles.manage')
          ? null
          : (savedForShell ?? (await savedUploadSettings(activeUser.id)))
        const { brand, sharing } = fullConfig.settings.customization.published
        const quota = storageQuotaBytes(fullConfig, activeUser)
        const quotasEnabled = quota !== null
        const quotaMB = bytesToMB(quota ?? 0)
        const formattedQuota = formatFileSize(quotaMB)
        const formattedUsed = formatFileSize(user.storageUsed)
        const usagePercentage =
          quotasEnabled && quotaMB > 0 ? (user.storageUsed / quotaMB) * 100 : 0

        page = {
          kind: 'profile',
          user: {
            id: user.id,
            name: user.name,
            email: user.email,
            image: user.image,
            storageUsed: user.storageUsed,
            roles: activeUser.roles,
            permissions: activeUser.permissions,
            randomizeFileUrls: user.randomizeFileUrls,
            urlId: user.urlId,
            vanityId: user.vanityId,
            fileCount: user._count.files,
            shortUrlCount: user._count.shortenedUrls,
            defaultFileExpiration: user.defaultFileExpiration,
            defaultFileExpirationAction: user.defaultFileExpirationAction,
          },
          quotasEnabled,
          formattedQuota,
          formattedUsed,
          usagePercentage,
          initialSection,
          initialEmbed: readPersonalEmbed(user.preferences),
          invitesInUsers,
          uploadBase: saved?.effective,
          appearance: {
            brand: { ...brand, logoLight: '', logoDark: '' },
            sharing,
          },
        }
        break
      }
    }

    return {
      ...base,
      dashboard,
      page,
    }
  }

  return { ...base, notFound: true }
}
