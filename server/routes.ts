import * as healthRoute from '@/app/api/health/route'
import type { Context, Hono, Next } from 'hono'

import { DOCUMENT_CACHE_CONTROL } from '@/lib/http/document'
import {
  getRequestUrl,
  hasNullByteInPath,
  hasQuery,
  requestPathname,
} from '@/lib/http/request'
import { isFileUrlPath, isSharePagePath } from '@/lib/middleware/constants'
import { URL_ID_LENGTH } from '@/lib/users/public-id-rules'

import { escapeAttr } from './html/escape'

function lazyModule<T>(load: () => Promise<T>): () => T | Promise<T> {
  let loaded: T | undefined
  let loading: Promise<T> | undefined
  return () => {
    if (loaded) return loaded
    if (!loading) {
      loading = load().then(
        (mod) => {
          loaded = mod
          return mod
        },
        (error) => {
          loading = undefined
          throw error
        }
      )
    }
    return loading
  }
}

const loadCrawlers = lazyModule(() => import('@/lib/embeds/crawlers'))
const loadNotFound = lazyModule(() => import('./html/not-found'))
const loadShareFile = lazyModule(() => import('./html/share-file'))
const loadShareFolder = lazyModule(() => import('./html/share-folder'))
const loadShell = lazyModule(() => import('./html/shell'))

async function renderNotFound(): Promise<Response> {
  const mod = loadNotFound()
  return (mod instanceof Promise ? await mod : mod).renderNotFoundPage()
}

const HTTP_METHODS = [
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
] as const

type HttpMethod = (typeof HTTP_METHODS)[number]

type RouteModule = Partial<
  Record<
    HttpMethod,
    (
      request: Request,
      // Each route types its own params, which come from its path below.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      context: { params: Promise<any> }
    ) => Promise<Response> | Response
  >
>

type RouteTable = Record<string, () => Promise<RouteModule>>

/**
 * Every route module by its path. The first match answers, so a path with a
 * parameter or `*` comes after the ones it would also match.
 */
const ROUTES: RouteTable = {
  '/favicon.ico': () => import('@/app/api/favicon/route'),
  '/.well-known/oauth-authorization-server': () =>
    import('@/app/.well-known/oauth-authorization-server/route'),
  '/.well-known/oauth-protected-resource': () =>
    import('@/app/.well-known/oauth-protected-resource/[[...resource]]/route'),
  '/.well-known/oauth-protected-resource/*': () =>
    import('@/app/.well-known/oauth-protected-resource/[[...resource]]/route'),

  // Audit
  '/api/audit': () => import('@/app/api/audit/route'),

  // Auth
  '/api/auth/email/cancel-change': () =>
    import('@/app/api/auth/email/cancel-change/route'),
  '/api/auth/email/capabilities': () =>
    import('@/app/api/auth/email/capabilities/route'),
  '/api/auth/email/change': () => import('@/app/api/auth/email/change/route'),
  '/api/auth/email/enroll': () => import('@/app/api/auth/email/enroll/route'),
  '/api/auth/email/request-reset': () =>
    import('@/app/api/auth/email/request-reset/route'),
  '/api/auth/email/resend': () => import('@/app/api/auth/email/resend/route'),
  '/api/auth/email/reset': () => import('@/app/api/auth/email/reset/route'),
  '/api/auth/email/status': () => import('@/app/api/auth/email/status/route'),
  '/api/auth/email/verify': () => import('@/app/api/auth/email/verify/route'),
  '/api/auth/passkeys/options': () =>
    import('@/app/api/auth/passkeys/options/route'),
  '/api/auth/register': () => import('@/app/api/auth/register/route'),
  '/api/auth/security/passkeys/options': () =>
    import('@/app/api/auth/security/passkeys/options/route'),
  '/api/auth/security/passkeys/recovery-codes': () =>
    import('@/app/api/auth/security/passkeys/recovery-codes/route'),
  '/api/auth/security/passkeys/require': () =>
    import('@/app/api/auth/security/passkeys/require/route'),
  '/api/auth/security/passkeys/verify': () =>
    import('@/app/api/auth/security/passkeys/verify/route'),
  '/api/auth/security/passkeys/:id': () =>
    import('@/app/api/auth/security/passkeys/[id]/route'),
  '/api/auth/security/recovery-codes': () =>
    import('@/app/api/auth/security/recovery-codes/route'),
  '/api/auth/security/totp/disable': () =>
    import('@/app/api/auth/security/totp/disable/route'),
  '/api/auth/security/totp/enable': () =>
    import('@/app/api/auth/security/totp/enable/route'),
  '/api/auth/security/totp/setup': () =>
    import('@/app/api/auth/security/totp/setup/route'),
  '/api/auth/security': () => import('@/app/api/auth/security/route'),
  '/api/auth/*': () => import('@/app/api/auth/[...nextauth]/route'),

  // Avatars, Customization, Favicon
  '/api/avatars/:filename': () => import('@/app/api/avatars/[filename]/route'),
  '/api/customization/assets': () =>
    import('@/app/api/customization/assets/route'),
  '/api/customization/preferences': () =>
    import('@/app/api/customization/preferences/route'),
  '/api/customization': () => import('@/app/api/customization/route'),
  '/api/favicon': () => import('@/app/api/favicon/route'),

  // Files
  '/api/files': () => import('@/app/api/files/route'),
  '/api/files/archive': () => import('@/app/api/files/archive/route'),
  '/api/files/chunks': () => import('@/app/api/files/chunks/route'),
  '/api/files/chunks/:uploadId/complete': () =>
    import('@/app/api/files/chunks/[uploadId]/complete/route'),
  '/api/files/chunks/:uploadId/part/:partNumber': () =>
    import('@/app/api/files/chunks/[uploadId]/part/[partNumber]/route'),
  '/api/files/chunks/:uploadId': () =>
    import('@/app/api/files/chunks/[uploadId]/route'),
  '/api/files/delete': () => import('@/app/api/files/delete/route'),
  '/api/files/folders': () => import('@/app/api/files/folders/route'),
  '/api/files/tags': () => import('@/app/api/files/tags/route'),
  '/api/files/timeline': () => import('@/app/api/files/timeline/route'),
  '/api/files/types': () => import('@/app/api/files/types/route'),
  '/api/files/:id/archive/entry': () =>
    import('@/app/api/files/[id]/archive/entry/route'),
  '/api/files/:id/archive/extract': () =>
    import('@/app/api/files/[id]/archive/extract/route'),
  '/api/files/:id/archive/share/entry': () =>
    import('@/app/api/files/[id]/archive/share/entry/route'),
  '/api/files/:id/archive/share': () =>
    import('@/app/api/files/[id]/archive/share/route'),
  '/api/files/:id/archive': () => import('@/app/api/files/[id]/archive/route'),
  '/api/files/:id/download': () =>
    import('@/app/api/files/[id]/download/route'),
  '/api/files/:id/expiry': () => import('@/app/api/files/[id]/expiry/route'),
  '/api/files/:id/name': () => import('@/app/api/files/[id]/name/route'),
  '/api/files/:id/ocr': () => import('@/app/api/files/[id]/ocr/route'),
  '/api/files/:id/thumbnail': () =>
    import('@/app/api/files/[id]/thumbnail/route'),
  '/api/files/:id': () => import('@/app/api/files/[id]/route'),
  '/api/files/*': () => import('@/app/api/files/[...path]/route'),

  // Folders
  '/api/folders/ensure': () => import('@/app/api/folders/ensure/route'),
  '/api/folders/:id': () => import('@/app/api/folders/[id]/route'),
  '/api/folders': () => import('@/app/api/folders/route'),

  // Health, Integrations, Invites
  '/api/health': async () => healthRoute,
  '/api/integrations': () => import('@/app/api/integrations/route'),
  '/api/invites/:id': () => import('@/app/api/invites/[id]/route'),
  '/api/invites': () => import('@/app/api/invites/route'),

  // MCP & OAuth
  '/api/mcp/transfer/:ticket': () =>
    import('@/app/api/mcp/transfer/[ticket]/route'),
  '/api/mcp': () => import('@/app/api/mcp/route'),
  '/api/oauth/authorize/resume': () =>
    import('@/app/api/oauth/authorize/resume/route'),
  '/api/oauth/authorize': () => import('@/app/api/oauth/authorize/route'),
  '/api/oauth/register': () => import('@/app/api/oauth/register/route'),
  '/api/oauth/revoke': () => import('@/app/api/oauth/revoke/route'),
  '/api/oauth/token': () => import('@/app/api/oauth/token/route'),
  '/api/oembed': () => import('@/app/api/oembed/route'),

  // Profile
  '/api/profile/avatar': () => import('@/app/api/profile/avatar/route'),
  '/api/profile/embed': () => import('@/app/api/profile/embed/route'),
  '/api/profile/export/prepared/download': () =>
    import('@/app/api/profile/export/prepared/download/route'),
  '/api/profile/export/prepared': () =>
    import('@/app/api/profile/export/prepared/route'),
  '/api/profile/export': () => import('@/app/api/profile/export/route'),
  '/api/profile/login-history': () =>
    import('@/app/api/profile/login-history/route'),
  '/api/profile/sessions/:id': () =>
    import('@/app/api/profile/sessions/[id]/route'),
  '/api/profile/sessions': () => import('@/app/api/profile/sessions/route'),
  '/api/profile/upload-preferences': () =>
    import('@/app/api/profile/upload-preferences/route'),
  '/api/profile/upload-token': () =>
    import('@/app/api/profile/upload-token/route'),
  '/api/profile': () => import('@/app/api/profile/route'),

  // Roles & Search
  '/api/roles/:id': () => import('@/app/api/roles/[id]/route'),
  '/api/roles': () => import('@/app/api/roles/route'),
  '/api/search': () => import('@/app/api/search/route'),

  // Settings
  '/api/settings/email/impact': () =>
    import('@/app/api/settings/email/impact/route'),
  '/api/settings/email/retry': () =>
    import('@/app/api/settings/email/retry/route'),
  '/api/settings/email/test': () =>
    import('@/app/api/settings/email/test/route'),
  '/api/settings/email': () => import('@/app/api/settings/email/route'),
  '/api/settings/favicon': () => import('@/app/api/settings/favicon/route'),
  '/api/settings/invites': () => import('@/app/api/settings/invites/route'),
  '/api/settings/maintenance/actions': () =>
    import('@/app/api/settings/maintenance/actions/route'),
  '/api/settings/maintenance/diagnostics': () =>
    import('@/app/api/settings/maintenance/diagnostics/route'),
  '/api/settings/maintenance/scan': () =>
    import('@/app/api/settings/maintenance/scan/route'),
  '/api/settings/maintenance': () =>
    import('@/app/api/settings/maintenance/route'),
  '/api/settings/search-index/live': () =>
    import('@/app/api/settings/search-index/live/route'),
  '/api/settings/search-index': () =>
    import('@/app/api/settings/search-index/route'),
  '/api/settings': () => import('@/app/api/settings/route'),

  // Setup, Storage, Tags, Updates
  '/api/setup/check': () => import('@/app/api/setup/check/route'),
  '/api/setup': () => import('@/app/api/setup/route'),
  '/api/tags/:id/apply': () => import('@/app/api/tags/[id]/apply/route'),
  '/api/tags/:id': () => import('@/app/api/tags/[id]/route'),
  '/api/tags': () => import('@/app/api/tags/route'),
  '/api/updates/check': () => import('@/app/api/updates/check/route'),

  // Upload profiles
  '/api/upload-profiles/default': () =>
    import('@/app/api/upload-profiles/default/route'),
  '/api/upload-profiles/:id/export': () =>
    import('@/app/api/upload-profiles/[id]/export/route'),
  '/api/upload-profiles/:id': () =>
    import('@/app/api/upload-profiles/[id]/route'),
  '/api/upload-profiles': () => import('@/app/api/upload-profiles/route'),

  // URLs
  '/api/urls/:id': () => import('@/app/api/urls/[id]/route'),
  '/api/urls': () => import('@/app/api/urls/route'),

  // Users
  '/api/users/:id/avatar': () => import('@/app/api/users/[id]/avatar/route'),
  '/api/users/:id/email': () => import('@/app/api/users/[id]/email/route'),
  '/api/users/:id/files/:fileId': () =>
    import('@/app/api/users/[id]/files/[fileId]/route'),
  '/api/users/:id/files': () => import('@/app/api/users/[id]/files/route'),
  '/api/users/:id/sessions': () =>
    import('@/app/api/users/[id]/sessions/route'),
  '/api/users/:id/urls/:urlId': () =>
    import('@/app/api/users/[id]/urls/[urlId]/route'),
  '/api/users/:id/urls': () => import('@/app/api/users/[id]/urls/route'),
  '/api/users/:id': () => import('@/app/api/users/[id]/route'),
  '/api/users': () => import('@/app/api/users/route'),

  // Short links
  '/u/:shortCode': () => import('@/app/(shorturl)/u/[shortCode]/route'),
}

/** A public file's own routes, for the addresses `isFileUrlPath` accepts. */
const FILE_ROUTES: RouteTable = {
  '/:userUrlId/:filename/direct': () =>
    import('@/app/(raw)/[userUrlId]/[filename]/direct/route'),
  '/:userUrlId/:filename/embed': () =>
    import('@/app/(raw)/[userUrlId]/[filename]/embed/route'),
  '/:userUrlId/:filename/media': () =>
    import('@/app/(raw)/[userUrlId]/[filename]/media/route'),
  '/:userUrlId/:filename/raw': () =>
    import('@/app/(raw)/[userUrlId]/[filename]/raw/route'),
}

/**
 * Whether the segment after `/api/files/` can be a file ID. A file's content
 * is at `/api/files/{URL ID}/{name}`, and its name can be that of a route
 * here, such as `download`. File IDs are longer than URL IDs.
 */
function namesFileId(pathname: string): boolean {
  const start = '/api/files/'.length
  return pathname.indexOf('/', start) !== start + URL_ID_LENGTH
}

/** The parameter that holds the rest of the path under each `*`. */
const CATCH_ALL_PARAMS: Record<string, string> = {
  '/.well-known/oauth-protected-resource/*': 'resource',
  '/api/files/*': 'path',
}

/**
 * The `Allow` value for a route module: its methods, HEAD with GET, and
 * OPTIONS, which every route answers.
 */
function allowedMethodsFor(mod: RouteModule): string {
  const allowed = new Set<string>(['OPTIONS'])
  for (const method of HTTP_METHODS) {
    if (typeof mod[method] === 'function') allowed.add(method)
  }
  if (typeof mod.GET === 'function') allowed.add('HEAD')
  return [...allowed].sort().join(', ')
}

/** What a page answers: it is only read. */
const PAGE_METHODS = 'GET, HEAD, OPTIONS'

/**
 * The answer to a method a route has no handler for: `204` with `Allow` for
 * OPTIONS, and `405` with `Allow` for anything else.
 */
function unhandledMethod(method: string, allow: string): Response {
  return new Response(null, {
    status: method === 'OPTIONS' ? 204 : 405,
    headers: { Allow: allow },
  })
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function param(c: Context, name: string): string {
  return c.req.param(name) ?? ''
}

/** Shared context for parameterless static routes. */
const STATIC_ROUTE_CONTEXT = Object.freeze({
  params: Promise.resolve(Object.freeze({})),
})

type SpaDataModule = typeof import('./spa-data')
type EmbedRouteModule =
  typeof import('@/app/(raw)/[userUrlId]/[filename]/embed/route')

function routeParams(c: Context, path: string) {
  const catchAll = CATCH_ALL_PARAMS[path]
  if (!catchAll) return c.req.param()
  const tail = requestPathname(c.req.raw).slice(path.length - 1)
  return { [catchAll]: tail ? tail.split('/').map(safeDecode) : [] }
}

/**
 * Every method on `path` goes to its module, including ones it has no handler
 * for, so a request never falls through to a later route such as
 * `/api/files/:id`.
 */
function mount(
  app: Hono,
  path: string,
  load: RouteTable[string],
  guard?: (pathname: string) => boolean
) {
  const isStatic = !path.includes(':') && !path.includes('*')
  let loadedMod: RouteModule | undefined
  let loadingMod: Promise<RouteModule> | undefined
  let allowHeader: string | undefined

  const getModule = (): Promise<RouteModule> => {
    if (!loadingMod) {
      loadingMod = load().then(
        (mod) => {
          loadedMod = mod
          return mod
        },
        (error) => {
          loadingMod = undefined
          throw error
        }
      )
    }
    return loadingMod
  }

  const dispatch = (
    c: Context,
    mod: RouteModule
  ): Response | Promise<Response> => {
    const method = c.req.method.toUpperCase()
    const handler = mod[method === 'HEAD' ? 'GET' : (method as HttpMethod)]
    if (!handler) {
      allowHeader ??= allowedMethodsFor(mod)
      return unhandledMethod(method, allowHeader)
    }
    const context = isStatic
      ? STATIC_ROUTE_CONTEXT
      : { params: Promise.resolve(routeParams(c, path)) }
    return handler(c.req.raw, context)
  }

  if (guard) {
    app.all(path, async (c, next) => {
      if (!guard(requestPathname(c.req.raw))) return next()
      return dispatch(c, loadedMod ?? (await getModule()))
    })
  } else {
    app.all(path, (c): Response | Promise<Response> =>
      loadedMod
        ? dispatch(c, loadedMod)
        : getModule().then((m) => dispatch(c, m))
    )
  }
}

/**
 * A page at `path` answers GET and HEAD with `handler`, OPTIONS with `204`
 * and other methods with `405`. A page whose `guard` rejects the address
 * leaves it to later routes.
 */
function page(
  app: Hono,
  path: string,
  handler: (c: Context) => Response | Promise<Response>,
  guard?: (pathname: string) => boolean
) {
  app.all(path, (c: Context, next: Next) => {
    if (guard && !guard(requestPathname(c.req.raw))) return next()
    const method = c.req.method.toUpperCase()
    if (method === 'GET' || method === 'HEAD')
      // A null byte, as in `routes`.
      return hasNullByteInPath(c.req.raw.url) ? renderNotFound() : handler(c)
    return unhandledMethod(method, PAGE_METHODS)
  })
}

/** A page that sends the visitor elsewhere: a `307` that no cache keeps. */
function pageRedirect(location: string): Response {
  return new Response(null, {
    status: 307,
    headers: {
      Location: location,
      'Cache-Control': DOCUMENT_CACHE_CONTROL,
    },
  })
}

async function handleSpaPage(
  c: Context,
  loadSpaData: () => SpaDataModule | Promise<SpaDataModule>
): Promise<Response> {
  const pathname = requestPathname(c.req.raw)
  const search = hasQuery(c.req.raw) ? getRequestUrl(c.req.raw).search : ''
  const { loadSpaBootstrap } = await loadSpaData()
  const bootstrap = await loadSpaBootstrap(c.req.raw, pathname, search)

  if (bootstrap.redirectTo) {
    return pageRedirect(bootstrap.redirectTo)
  }

  if (bootstrap.notFound) {
    return renderNotFound()
  }

  const extraMeta: string[] = []
  if (bootstrap.robots) {
    extraMeta.push(
      `<meta name="robots" content="${escapeAttr(bootstrap.robots)}">`
    )
  }
  if (bootstrap.referrer) {
    extraMeta.push(
      `<meta name="referrer" content="${escapeAttr(bootstrap.referrer)}">`
    )
  }

  const shellMod = loadShell()
  const { renderSpaShell } =
    shellMod instanceof Promise ? await shellMod : shellMod
  return renderSpaShell({
    title: bootstrap.title,
    description: bootstrap.description,
    bootstrap,
    recovery: bootstrap.recovery,
    headExtra: extraMeta.length > 0 ? extraMeta.join('\n') : undefined,
  })
}

/**
 * Registers the route modules, SPA pages, redirects, public share pages and
 * the 404 page, in the order they match.
 */
export function registerRoutes(app: Hono): void {
  let spaData: SpaDataModule | undefined
  let spaDataLoading: Promise<SpaDataModule> | undefined
  const loadSpaData = (): SpaDataModule | Promise<SpaDataModule> => {
    if (spaData) return spaData
    if (!spaDataLoading) {
      spaDataLoading = import('./spa-data').then(
        (mod) => {
          spaData = mod
          return mod
        },
        (error) => {
          spaDataLoading = undefined
          throw error
        }
      )
    }
    return spaDataLoading
  }

  let embedRoute: EmbedRouteModule | undefined
  let embedRouteLoading: Promise<EmbedRouteModule> | undefined
  const loadEmbedRoute = (): EmbedRouteModule | Promise<EmbedRouteModule> => {
    if (embedRoute) return embedRoute
    if (!embedRouteLoading) {
      embedRouteLoading =
        import('@/app/(raw)/[userUrlId]/[filename]/embed/route').then(
          (mod) => {
            embedRoute = mod
            return mod
          },
          (error) => {
            embedRouteLoading = undefined
            throw error
          }
        )
    }
    return embedRouteLoading
  }

  const spaPageHandler = (c: Context) => handleSpaPage(c, loadSpaData)

  for (const [path, load] of Object.entries(ROUTES))
    mount(
      app,
      path,
      load,
      path.startsWith('/api/files/:id/') ? namesFileId : undefined
    )

  // ── 1. Internal SPA bootstrap JSON endpoint ───────────────────────────────
  page(app, '/_flare/data', async (c) => {
    const url = getRequestUrl(c.req.raw)
    const targetPath = url.searchParams.get('path') || '/'
    const targetSearch = url.searchParams.get('search') || ''
    const { loadSpaBootstrap } = await loadSpaData()
    const bootstrap = await loadSpaBootstrap(
      c.req.raw,
      targetPath,
      targetSearch
    )
    return Response.json(bootstrap, {
      status: bootstrap.notFound ? 404 : 200,
      headers: { 'Cache-Control': 'private, no-store' },
    })
  })

  // ── 2. Pure server redirects ──────────────────────────────────────────────
  page(app, '/', () => pageRedirect('/dashboard'))

  // ── 3. SPA shell routes (/setup, /auth/*, /dashboard, /dashboard/*) ───────
  page(app, '/setup', spaPageHandler)
  page(app, '/auth/*', spaPageHandler)
  page(app, '/dashboard', spaPageHandler)
  page(app, '/dashboard/*', spaPageHandler)

  // ── 4. Shared folder routes (/s/folders/*) ────────────────────────────────
  page(app, '/s/folders/:token', async (c) => {
    const mod = loadShareFolder()
    const { renderSharedFolderPage } = mod instanceof Promise ? await mod : mod
    return renderSharedFolderPage(c.req.raw, { token: param(c, 'token') })
  })
  page(app, '/s/folders/:token/files/:fileId', async (c) => {
    const mod = loadShareFolder()
    const { renderSharedFolderFilePage } =
      mod instanceof Promise ? await mod : mod
    return renderSharedFolderFilePage(c.req.raw, {
      token: param(c, 'token'),
      fileId: param(c, 'fileId'),
    })
  })

  // ── 5. Public file routes (AFTER all reserved prefixes, gated by guard) ───
  for (const [path, load] of Object.entries(FILE_ROUTES)) {
    mount(app, path, load, isFileUrlPath)
  }

  // Public file share page, or its preview for a link-preview crawler
  page(
    app,
    '/:userUrlId/:filename',
    async (c) => {
      const params = {
        userUrlId: param(c, 'userUrlId'),
        filename: param(c, 'filename'),
      }
      const crawlersMod = loadCrawlers()
      const { identifyCrawler } =
        crawlersMod instanceof Promise ? await crawlersMod : crawlersMod
      if (!identifyCrawler(c.req.header('user-agent'))) {
        const shareMod = loadShareFile()
        const { renderFileSharePage } =
          shareMod instanceof Promise ? await shareMod : shareMod
        return renderFileSharePage(c.req.raw, params)
      }
      const embed = await loadEmbedRoute()
      return embed.GET(c.req.raw, { params: Promise.resolve(params) })
    },
    isSharePagePath
  )

  // ── 6. 404 fallback ───────────────────────────────────────────────────────
  app.notFound(() => renderNotFound())
}
