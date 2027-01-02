import type {
  DashboardInitialLibrary,
  DashboardShellData,
  SpaBootstrapPayload,
  SpaDocumentHead,
  SpaPageData,
} from '@/client/bootstrap'
import { resolveFaviconLink } from '@/server/html/shell'

import { filtersFromAddress } from '@/components/audit/audit-filters'
import {
  PROFILE_ITEM,
  canOpen,
  canSeeInvites,
  isDashboardPage,
} from '@/components/dashboard/navigation'
import { initialThemeStyles } from '@/components/theme/initial-theme-styles'

import { type Session, getServerSession } from '@/lib/auth/server'
import { SIGN_IN_PATH, isLocalSignIn } from '@/lib/auth/sign-in'
import { getConfig, getConfigOrDefaults } from '@/lib/config'
import { maxUploadLimitBytes } from '@/lib/config/limits'
import { isOidcProviderConfigured } from '@/lib/config/oidc'
import { redactSettings } from '@/lib/config/views'
import { customStylesheet } from '@/lib/customization/custom-code'
import { RECOVERY_APPEARANCE } from '@/lib/customization/defaults'
import { readPersonalAppearance } from '@/lib/customization/schema'
import { showsShareFooter } from '@/lib/customization/sharing'
import { prisma } from '@/lib/database/prisma'
import { getDocumentationUrl } from '@/lib/documentation'
import { getEmailCapabilities, getEmailConfig } from '@/lib/email/config'
import { isEnforcedVerificationMode } from '@/lib/email/policy'
import { readPersonalEmbed } from '@/lib/embeds/schema'
import { accountFileTypes, fileListPage } from '@/lib/files/list'
import { fileTimeline } from '@/lib/files/timeline'
import { listFolders } from '@/lib/folders/service'
import {
  API_SCOPES,
  MCP_SCOPE,
  requestPermissions,
} from '@/lib/integrations/bearer-routes'
import { INVITE_LINK_MESSAGES } from '@/lib/invites/rules'
import { everyoneCanInvite, inspectInvite } from '@/lib/invites/service'
import {
  TIMEZONE_COOKIE,
  folderDestination,
  listQuery,
  readLibraryFilters,
  timelineWindow,
} from '@/lib/library/contract'
import {
  TIMELINE_PAGE_SIZE,
  requestBuckets,
} from '@/lib/library/timeline-layout'
import { scopeAvailable } from '@/lib/mcp/catalog'
import { returnDestination, shownClientName } from '@/lib/mcp/clients'
import { administrationOn, mcpEnabled } from '@/lib/mcp/settings'
import { readConsentRequest } from '@/lib/oauth/authorize'
import { PENDING_COOKIE } from '@/lib/oauth/constants'
import { allows } from '@/lib/permissions/actions'
import { type Permission, hasPermission } from '@/lib/permissions/catalog'
import {
  PROFILE_SECTIONS,
  readPreferenceSection,
} from '@/lib/preferences/navigation'
import { getBuildInfo } from '@/lib/releases'
import { normalizePathname, normalizeSearch } from '@/lib/router/address'
import { parseCookieHeader } from '@/lib/runtime/request-scope'
import { publicOrigin } from '@/lib/security/public-origin'
import {
  SETUP_PATH,
  getSetupSignInPath,
  getSetupStep,
} from '@/lib/setup/navigation'
import { isSetupComplete, pageSetupStatus } from '@/lib/setup/status'
import { listTags } from '@/lib/tags/manage'
import { storageQuotaBytes } from '@/lib/uploads/capacity'
import { readUploadPreferences } from '@/lib/uploads/location/preference'
import { ownFolder, savedUploadSettings } from '@/lib/uploads/saved-settings'
import { findUserSummary } from '@/lib/users/admin'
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
  if (new URL(request.url).pathname !== '/dashboard') return undefined

  const filters = readLibraryFilters(searchParams)
  // Keep initial HTML TTFB fast: skip search queries and deep legacy page offsets.
  if (filters.search || filters.page !== 1) return undefined

  try {
    const query = listQuery(filters)
    const timelineParams = new URLSearchParams(query)
    timelineParams.set('groupBy', filters.groupBy)
    timelineParams.set(
      'timezone',
      parseCookieHeader(request.headers.get('cookie')).get(TIMEZONE_COOKIE) ??
        'UTC'
    )

    const timeline = await fileTimeline(userId, timelineParams).catch(() => {
      // The cookie can hold anything, or a zone PostgreSQL doesn't know.
      timelineParams.set('timezone', 'UTC')
      return fileTimeline(userId, timelineParams)
    })
    const pages: DashboardInitialLibrary['pages'] = {}

    if (timeline.total > 0 && timeline.buckets.length > 0) {
      const bucketsToLoad = []
      let covered = 0
      for (const bucket of requestBuckets(timeline.buckets)) {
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
          const { files, pagination } = await fileListPage(userId, window.query)
          // A deletion between the counts and the cards can leave a hole
          // even when the first page still fills. Let Files read a fresh view.
          if (
            pagination.total !== bucket.count ||
            files.length !== window.length
          )
            return null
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
      for (const page of loaded) {
        if (!page) return undefined
        const [key, files] = page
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

/** Longer lists would hold up the page more than reading them after it. */
const FIRST_LIST_MAX = 100

/**
 * What a dashboard page asks for as soon as it runs, by API path, under each
 * route's permissions. The page asks for whatever is missing here.
 */
async function firstAnswers(pathname: string, user: Session['user']) {
  const [account] = await prisma.$queryRaw<
    { preferences: unknown; longTags: boolean; longFolders: boolean }[]
  >`
    SELECT preferences,
      EXISTS (SELECT 1 FROM "VaultTag" WHERE "userId" = ${user.id}
        OFFSET ${FIRST_LIST_MAX}::int) AS "longTags",
      EXISTS (SELECT 1 FROM "VaultFolder" WHERE "userId" = ${user.id}
        OFFSET ${FIRST_LIST_MAX}::int) AS "longFolders"
    FROM "User" WHERE id = ${user.id}
  `.catch(() => [])
  if (!account) return undefined

  const reads: Record<string, () => Promise<unknown>> = {
    '/api/customization/preferences': async () => ({
      data: readPersonalAppearance(account.preferences),
    }),
  }
  if (
    pathname === '/dashboard' ||
    pathname === '/dashboard/upload' ||
    pathname === '/dashboard/paste'
  ) {
    if (!account.longTags) reads['/api/tags'] = () => listTags(user.id)
    if (!account.longFolders) reads['/api/folders'] = () => listFolders(user.id)
  }
  if (pathname === '/dashboard')
    reads['/api/files/types'] = async () => ({
      types: await accountFileTypes(user.id),
    })
  return Object.fromEntries(
    await Promise.all(
      Object.entries(reads)
        .filter(([path]) =>
          (requestPermissions('GET', path) ?? []).every((permission) =>
            hasPermission(user, permission)
          )
        )
        .map(async ([path, read]) => [
          path,
          await read().catch(() => undefined),
        ])
    )
  )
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
  const pathname = normalizePathname(rawPathname)
  const normalizedSearch = normalizeSearch(rawSearch)
  const searchParams = new URLSearchParams(normalizedSearch)

  // While the database can't say who is signed in, the sign-in pages still
  // render. Any other page fails instead of sending a signed-in person there.
  const needsSession =
    !pathname.startsWith('/auth/') || pathname === '/auth/connect'

  const [config, setupComplete, session] = await Promise.all([
    getConfigOrDefaults(),
    pageSetupStatus(),
    getServerSession(request).catch((error: unknown) => {
      if (needsSession) throw error
      return undefined
    }),
  ])

  // The live session decides: a token's old admin role is not sufficient.
  const recovery =
    pathname === '/dashboard/settings' &&
    singleParam(searchParams, 'recovery') === '1' &&
    Boolean(session?.user) &&
    !session?.user?.emailAccessRequired &&
    hasPermission(session?.user, 'appearance.manage')

  const appearance = recovery
    ? RECOVERY_APPEARANCE
    : config.settings.customization.published

  let head: SpaDocumentHead | undefined
  if (new URL(request.url).pathname === '/_flare/data') {
    head = {
      themeCss: initialThemeStyles(config, recovery),
      customCss: recovery
        ? ''
        : customStylesheet(config.settings.advanced.customCSS),
      favicon: resolveFaviconLink(config),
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
    session,
    showFooter: config.settings.general.credits.showFooter,
    showShareFooter: showsShareFooter(
      config.settings.customization.published,
      config.settings.general.credits.showFooter
    ),
    ...(head ? { head } : {}),
  }

  // Auth & setup routes
  if (pathname === '/setup') {
    const documentationUrl = getDocumentationUrl(
      getBuildInfo(),
      'hosting/docker.html#create-your-account'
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
    const authRedirect = pageSessionRedirect(session)
    if (authRedirect) return { ...base, redirectTo: authRedirect }
    if (!hasPermission(session.user, 'administrator')) {
      return { ...base, redirectTo: '/dashboard' }
    }
    const email = await getEmailConfig()
    const { draft, published } = config.settings.customization
    let resumeStep = getSetupStep(step)
    // The appearance step only knows its own starting looks. Saving it would
    // replace a theme or draft made in Settings.
    if (resumeStep === 'appearance' && (draft || published.theme.enabled))
      resumeStep = 'email'
    return {
      ...base,
      page: {
        kind: 'setup',
        documentationUrl,
        resumeStep,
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
    return {
      ...base,
      title: `Choose a new password · ${base.title}`,
      robots: 'noindex, nofollow',
      referrer: 'no-referrer',
      page: { kind: 'reset-password' },
    }
  }

  if (pathname === '/auth/verify-email') {
    return {
      ...base,
      title: `Confirm your email · ${base.title}`,
      robots: 'noindex, nofollow',
      referrer: 'no-referrer',
      page: { kind: 'verify-email' },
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

    // For a page load only; a navigation already has these.
    const answers = () =>
      head ? undefined : firstAnswers(pathname, activeUser)
    // Beside the library, which takes longest. Other pages may still redirect.
    const besideLibrary = pathname === '/dashboard' ? answers() : undefined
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
        page = { kind: 'users' }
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
        const [saved, folder] = await Promise.all([
          savedForShell
            ? Promise.resolve(savedForShell)
            : savedUploadSettings(activeUser.id),
          ownFolder(activeUser.id, folderDestination(requestedFolder)),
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
          tips: tips.createProfile || tips.tools ? tips : null,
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
          buildInfo: getBuildInfo(),
          recovery,
          initialEveryoneCanInvite: inviteAccess,
          publicAddress: publicOrigin()?.href.replace(/\/+$/, '') ?? null,
        }
        break
      }

      case '/dashboard/profile': {
        const section = readPreferenceSection(
          singleParam(searchParams, 'section'),
          PROFILE_SECTIONS,
          'account'
        )
        const invitesInUsers =
          canOpen(activeUser, '/dashboard/users') && canSeeInvites(activeUser)
        if (invitesInUsers && section === 'invites') {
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
            urlId: user.urlId,
            vanityId: user.vanityId,
            fileCount: user._count.files,
            shortUrlCount: user._count.shortenedUrls,
          },
          quotasEnabled,
          formattedQuota,
          formattedUsed,
          usagePercentage,
          initialEmbed: readPersonalEmbed(user.preferences),
          initialRemoveLocation: readUploadPreferences(user.preferences)
            .removeLocation,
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
      answers: await (besideLibrary ?? answers()),
      dashboard,
      page,
    }
  }

  return { ...base, notFound: true }
}
