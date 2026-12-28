import { syncClientSession } from '@/lib/auth/client'
import type { Session } from '@/lib/auth/server'
import { normalizePathname } from '@/lib/router/address'
import type { PrepareVisitInput, RouterVisit } from '@/lib/router/context'

import {
  type DashboardShellData,
  type SpaBootstrapPayload,
  type SpaDataResponse,
  fetchPage,
  invalidateRouteDataCache,
  readPrefetch,
  routeDataSearch,
  sessionCacheIdentity,
} from './bootstrap'
import {
  isDashboardPathname,
  isKnownSpaRoute,
  preloadRouteChunk,
} from './pages/routes'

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
  if (!hasDashboardShell) return false
  switch (normalizePathname(pathname)) {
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

export type PageData = ReturnType<typeof createPageData>

/**
 * Decides what each visit shows: a refresh reads the page again while it stays
 * on screen; a link uses a page prefetched in the last 30 seconds or reads it
 * again; Back and Forward show what that visit showed; a link to the page
 * already open, or an address written straight to the history, keeps the page
 * and its data.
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
    result: PageResult = { data: null, error: null, at: 0 }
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
    answer = fetchPage(pathname, search)
  ): PageResource {
    const request = { ...context }
    const promise = answer.then(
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

  // Back and Forward reopen a visit even if the page wrote a new search
  // to the address. A link can reuse the current page only for the same key.
  function revisit(id: string, pathname: string, dataKey?: string) {
    const resource = visits.get(id)
    if (!resource || resource.account !== context.account) return
    if (resource.pathname !== pathname) return
    if (dataKey !== undefined && resource.dataKey !== dataKey) return

    // Keep an in-flight read, retry failures and show settled data again
    // with the newest shell.
    const result = settledValue(resource)
    if (!result) return resource
    if (result.error || result.accountChanged) return
    return known(pathname, resource.dataKey, result)
  }

  function resourceFor(input: PrepareVisitInput): PageResource {
    const pathname = normalizePathname(input.location.pathname)
    const search = routeDataSearch(pathname, input.location.search)
    const dataKey = `${pathname}${search}`

    // Unknown addresses are answered by the view itself.
    if (!isKnownSpaRoute(pathname)) return known(pathname, dataKey)

    let previous: PageResource | undefined
    switch (input.kind) {
      // The document's address, whose data came with it.
      case 'initial':
        return known(pathname, dataKey, { data: bootstrap, error: null, at: 0 })
      case 'refresh':
        return load(pathname, search, dataKey)
      case 'traverse':
        previous = revisit(input.id, pathname)
        break
      case 'push':
      case 'replace':
        previous = revisit(input.previous?.id ?? '', pathname, dataKey)
        break
    }
    if (previous) return previous

    // Load code alongside the data, even on a click without hover. The
    // route loader reuses any import already started by a prefetch.
    void preloadRouteChunk(pathname, 'visit')
    const prefetch = readPrefetch(pathname, search, context.identity)
    if (prefetch?.data) {
      const result = { data: prefetch.data, error: null, at: prefetch.at }
      noteShell(context.account, result)
      return known(pathname, dataKey, result)
    }
    const shell = newestShell()?.shell ?? null
    const immediate = isClientImmediateRoute(
      pathname,
      search,
      shell !== null,
      shell?.saved != null,
      context.userId !== null
    )
    // Even when drawn at once, the server is still asked (a prefetch on
    // its way answers it). A session that ended elsewhere then leads to
    // sign-in rather than to a page whose reads all fail.
    const pending = load(pathname, search, dataKey, prefetch?.promise)
    return immediate ? known(pathname, dataKey) : pending
  }

  function prepare(input: PrepareVisitInput): unknown {
    const { id } = input
    const resource = resourceFor(input)
    visits.delete(id)
    visits.set(id, resource)
    while (visits.size > REMEMBERED_VISITS) {
      const oldest = visits.keys().next().value
      if (oldest === undefined) break
      visits.delete(oldest)
    }
    return resource
  }

  return {
    prepare,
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
