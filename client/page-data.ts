import { syncClientSession } from '@/lib/auth/client'
import type { Session } from '@/lib/auth/server'
import { normalizePathname } from '@/lib/router/address'
import type { PrepareVisitInput, RouterVisit } from '@/lib/router/context'
import { getSetupResumePath } from '@/lib/setup/navigation'

import {
  type DashboardShellData,
  type SpaBootstrapPayload,
  type SpaDataResponse,
  fetchRouteData,
  invalidateRouteDataCache,
  readCachedRoute,
  routeDataSearch,
  sessionCacheIdentity,
} from './bootstrap'
import { isDashboardPathname, isKnownSpaRoute } from './pages/routes'

/** Old addresses the view sends on to where their page lives now. */
export const LEGACY_REDIRECTS: Record<string, string> = {
  '/setup/email': getSetupResumePath('email'),
  '/dashboard/integrations': '/dashboard/profile?section=integrations',
  '/dashboard/upload-profiles':
    '/dashboard/profile?section=uploads#upload-profiles',
}

/** What a visit shows: its page's data, or why there is none. */
export interface PageResult {
  data: SpaDataResponse | null
  error: Error | null
  /** When the server answered (0 for the page the server sent first). */
  at: number
  /** The server answered for another account than the one that asked. */
  accountChanged?: boolean
}

/** A visit's data, read with `use(resource.promise)`. */
export interface PageResource {
  /** The account it was read for: a user ID, or `anon`. */
  account: string
  pathname: string
  dataKey: string
  promise: Promise<PageResult>
}

/** Who is asking. */
interface PageContext {
  account: string
  identity: string
  userId: string | null
}

/** The newest dashboard shell the server sent for an account. */
interface LatestShell {
  account: string
  shell: DashboardShellData
  at: number
}

/** Back and Forward show these again without asking the server. */
const REMEMBERED_VISITS = 30

type Tracked<T> = Promise<T> & {
  status?: 'pending' | 'fulfilled' | 'rejected'
  value?: T
}

// `use()` reads a settled promise at once when it carries React's status
// fields, so a page whose data is known never waits a tick.
function settled(result: PageResult): Promise<PageResult> {
  const promise: Tracked<PageResult> = Promise.resolve(result)
  promise.status = 'fulfilled'
  promise.value = result
  return promise
}

function tracked(promise: Promise<PageResult>): Promise<PageResult> {
  const result: Tracked<PageResult> = promise
  result.status = 'pending'
  void result.then((value) => {
    result.status = 'fulfilled'
    result.value = value
  })
  return result
}

function settledValue(resource: PageResource): PageResult | undefined {
  const promise: Tracked<PageResult> = resource.promise
  return promise.status === 'fulfilled' ? promise.value : undefined
}

export function accountOf(session: Session | null | undefined): string {
  return session?.user?.id ?? 'anon'
}

/**
 * Pages drawn without waiting for their data: they load what they show
 * themselves, given the dashboard shell (and for Paste, the saved upload
 * settings in it).
 */
export function isClientImmediateRoute(
  pathname: string,
  search: string,
  hasDashboardShell: boolean,
  hasSavedUploadSettings: boolean,
  hasUserId: boolean
): boolean {
  const normalized = normalizePathname(pathname)
  if (
    normalized === '/auth/reset-password' ||
    normalized === '/auth/verify-email'
  ) {
    return true
  }
  if (!hasDashboardShell) return false
  switch (normalized) {
    case '/dashboard':
    case '/dashboard/urls':
    case '/dashboard/roles':
    case '/dashboard/users':
      return true
    case '/dashboard/paste':
      return hasSavedUploadSettings && hasUserId
    case '/dashboard/audit': {
      const params = new URLSearchParams(search)
      return !params.get('actorId')
    }
    default:
      return false
  }
}

function initialResult(
  bootstrap: SpaBootstrapPayload,
  dataKey: string,
  account: string
): PageResult | null {
  const path = normalizePathname(
    bootstrap.path ??
      (typeof window !== 'undefined' ? window.location.pathname : '/')
  )
  const search = routeDataSearch(
    path,
    bootstrap.search ??
      (typeof window !== 'undefined' ? window.location.search : '')
  )
  if (`${path}${search}` !== dataKey) return null
  if (accountOf(bootstrap.session) !== account) return null
  if (
    bootstrap.page === undefined &&
    bootstrap.redirectTo === undefined &&
    bootstrap.notFound === undefined
  ) {
    return null
  }
  return {
    data: {
      title: bootstrap.title,
      appearance: bootstrap.appearance,
      legacyTheme: bootstrap.legacyTheme,
      recovery: bootstrap.recovery,
      setupComplete: bootstrap.setupComplete,
      session: bootstrap.session,
      showFooter: bootstrap.showFooter,
      showShareFooter: bootstrap.showShareFooter,
      dashboard: bootstrap.dashboard,
      page: bootstrap.page,
      redirectTo: bootstrap.redirectTo,
      notFound: bootstrap.notFound,
    },
    error: null,
    at: 0,
  }
}

export type PageData = ReturnType<typeof createPageData>

/**
 * Decides what each visit shows, the way Next.js's router did for this app:
 * a refresh reads the page again while it stays on screen; a link uses a page
 * prefetched in the last 30 seconds or reads it again; Back and Forward show
 * what that visit showed; a link to the page already open, or an address
 * written straight to the history, keeps the page and its data.
 */
export function createPageData(bootstrap: SpaBootstrapPayload) {
  const context: PageContext = {
    account: accountOf(bootstrap.session),
    identity: sessionCacheIdentity(bootstrap.session),
    userId: bootstrap.session?.user?.id ?? null,
  }
  let latest: LatestShell | null = bootstrap.dashboard
    ? { account: context.account, shell: bootstrap.dashboard, at: 0 }
    : null
  const visits = new Map<string, PageResource>()

  function remember(id: string, resource: PageResource): PageResource {
    visits.delete(id)
    visits.set(id, resource)
    while (visits.size > REMEMBERED_VISITS) {
      const oldest = visits.keys().next().value
      if (oldest === undefined) break
      visits.delete(oldest)
    }
    return resource
  }

  // Another account, new roles or a new email status: nothing read before,
  // no visit and no shell, is shown again, not even by Back. The page on
  // screen stays all the same.
  function adopt(identity: string) {
    if (identity === context.identity) return
    context.identity = identity
    visits.clear()
    latest = null
  }

  function newestShell(): LatestShell | null {
    return latest && latest.account === context.account ? latest : null
  }

  function noteShell(account: string, result: PageResult) {
    const shell = result.data?.dashboard
    if (!shell || result.accountChanged) return
    if (latest && latest.account === account && latest.at > result.at) return
    latest = { account, shell, at: result.at }
  }

  function known(
    pathname: string,
    dataKey: string,
    result: PageResult
  ): PageResource {
    // A dashboard page shown again, or drawn before its data, gets the newest
    // shell: Back to an older visit keeps today's upload settings and limits.
    const newest = isDashboardPathname(pathname) ? newestShell() : null
    const current =
      newest &&
      !result.error &&
      !result.accountChanged &&
      (!result.data?.dashboard || newest.at > result.at)
        ? { ...result, data: { ...result.data, dashboard: newest.shell } }
        : result
    return {
      account: context.account,
      pathname,
      dataKey,
      promise: settled(current),
    }
  }

  // Shows a visit's data again, with the newest shell once it has settled.
  function again(resource: PageResource): PageResource {
    const value = settledValue(resource)
    return value ? known(resource.pathname, resource.dataKey, value) : resource
  }

  // Applies what the server says about the session to this tab's session.
  function reconcile(data: SpaDataResponse, request: PageContext): PageResult {
    const at = Date.now()
    // The session changed here while this was loading: that change is newer.
    if (data.session === undefined || context.identity !== request.identity) {
      return { data, error: null, at }
    }
    const identity = sessionCacheIdentity(data.session)
    if (identity === request.identity) return { data, error: null, at }
    if ((data.session?.user?.id ?? null) !== request.userId) {
      // Signed in as someone else (or out) elsewhere: this tab follows, and
      // the page is read again for that account.
      invalidateRouteDataCache()
      syncClientSession(data.session ?? null)
      return { data: null, error: null, at, accountChanged: true }
    }
    // The same account with new roles or a new email status.
    adopt(identity)
    syncClientSession(data.session ?? null)
    return { data, error: null, at }
  }

  function load(
    pathname: string,
    search: string,
    dataKey: string,
    force: boolean
  ): PageResource {
    const request = { ...context }
    const promise = fetchRouteData(pathname, search, {
      force,
      keep: false,
      sessionIdentity: request.identity,
    }).then(
      (data) => {
        const result = reconcile(data, request)
        noteShell(request.account, result)
        return result
      },
      (error: unknown): PageResult => ({
        data: null,
        error:
          error instanceof Error ? error : new Error('Couldn’t load this page'),
        at: Date.now(),
      })
    )
    return {
      account: request.account,
      pathname,
      dataKey,
      promise: tracked(promise),
    }
  }

  // A visit's data that can be shown again: same account, same page, and
  // not a failed read (those are tried again).
  function reusable(
    resource: PageResource | undefined,
    pathname: string
  ): resource is PageResource {
    if (!resource || resource.account !== context.account) return false
    if (resource.pathname !== pathname) return false
    const value = settledValue(resource)
    return !value || (!value.error && !value.accountChanged)
  }

  function prepare(input: PrepareVisitInput): PageResource {
    const pathname = normalizePathname(input.location.pathname)
    const search = routeDataSearch(pathname, input.location.search)
    const dataKey = `${pathname}${search}`

    // Unknown addresses and old aliases are answered by the view itself.
    if (!isKnownSpaRoute(pathname) || LEGACY_REDIRECTS[pathname]) {
      return remember(
        input.id,
        known(pathname, dataKey, { data: null, error: null, at: 0 })
      )
    }

    switch (input.kind) {
      case 'initial': {
        const initial = initialResult(bootstrap, dataKey, context.account)
        if (initial)
          return remember(input.id, known(pathname, dataKey, initial))
        break
      }
      case 'refresh':
        return remember(input.id, load(pathname, search, dataKey, true))
      case 'traverse': {
        const shown = visits.get(input.id)
        if (reusable(shown, pathname)) return remember(input.id, again(shown))
        break
      }
      case 'push':
      case 'replace': {
        const previous = visits.get(input.previous?.id ?? '')
        if (reusable(previous, pathname) && previous.dataKey === dataKey) {
          return remember(input.id, again(previous))
        }
        break
      }
    }

    const cached = readCachedRoute(pathname, search, context.identity)
    if (cached) {
      const result = { data: cached.data, error: null, at: cached.fetchedAt }
      noteShell(context.account, result)
      return remember(input.id, known(pathname, dataKey, result))
    }
    const shell = newestShell()?.shell ?? null
    if (
      isClientImmediateRoute(
        pathname,
        search,
        shell !== null,
        shell?.saved != null,
        context.userId !== null
      )
    ) {
      // Drawn at once, but the server is still asked, as every Next.js
      // navigation did (a prefetch on its way answers it): a session that
      // ended elsewhere then leads to sign-in rather than to a page whose
      // reads all fail.
      if (isDashboardPathname(pathname)) {
        void load(pathname, search, dataKey, false).promise
      }
      return remember(
        input.id,
        known(pathname, dataKey, { data: null, error: null, at: 0 })
      )
    }

    return remember(input.id, load(pathname, search, dataKey, false))
  }

  return {
    prepare: (input: PrepareVisitInput): unknown => prepare(input),
    /** The session cache identity prefetches are keyed by. */
    identity: () => context.identity,
    /** Keeps the session `prepare` reads for current. */
    note(session: Session | null | undefined) {
      context.account = accountOf(session)
      adopt(sessionCacheIdentity(session))
      context.userId = session?.user?.id ?? null
    },
  }
}

/** The data a visit carries, when it was prepared by `createPageData`. */
export function pageResourceOf(visit: RouterVisit): PageResource | null {
  const data = visit.data as Partial<PageResource> | null | undefined
  return data && data.promise instanceof Promise ? (data as PageResource) : null
}
