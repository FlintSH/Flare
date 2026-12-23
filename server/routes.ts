import * as rawDirectRoute from '@/app/(raw)/[userUrlId]/[filename]/direct/route'
import * as rawEmbedRoute from '@/app/(raw)/[userUrlId]/[filename]/embed/route'
import * as rawMediaRoute from '@/app/(raw)/[userUrlId]/[filename]/media/route'
import * as rawFileRoute from '@/app/(raw)/[userUrlId]/[filename]/raw/route'
import * as shortUrlRoute from '@/app/(shorturl)/u/[shortCode]/route'
import * as auditRoute from '@/app/api/audit/route'
import * as authNextAuthRoute from '@/app/api/auth/[...nextauth]/route'
import * as filesIdDownloadRoute from '@/app/api/files/[id]/download/route'
import * as filesIdRoute from '@/app/api/files/[id]/route'
import * as filesIdThumbnailRoute from '@/app/api/files/[id]/thumbnail/route'
import * as filesFoldersRoute from '@/app/api/files/folders/route'
import * as filesRoute from '@/app/api/files/route'
import * as filesTagsRoute from '@/app/api/files/tags/route'
import * as filesTimelineRoute from '@/app/api/files/timeline/route'
import * as filesTypesRoute from '@/app/api/files/types/route'
import * as healthRoute from '@/app/api/health/route'
import type { Context, Hono, Next } from 'hono'

import { getRequestSession } from '@/lib/auth/server'
import { SIGN_IN_PATH } from '@/lib/auth/sign-in'
import { DOCUMENT_CACHE_CONTROL } from '@/lib/http/document'
import { headResponse } from '@/lib/http/head'
import { isFileUrlPath, isSharePagePath } from '@/lib/middleware/constants'
import { SETUP_PATH, getSetupResumePath } from '@/lib/setup/navigation'
import { isSetupComplete } from '@/lib/setup/status'

import { escapeAttr } from './html/escape'
import { renderNotFoundPage } from './html/not-found'
import { renderFileSharePage } from './html/share-file'
import {
  renderSharedFolderFilePage,
  renderSharedFolderPage,
} from './html/share-folder'
import { renderSpaShell } from './html/shell'

let spaDataModule: Promise<typeof import('./spa-data')> | null = null

function loadSpaDataModule(): Promise<typeof import('./spa-data')> {
  if (!spaDataModule) {
    const current = import('./spa-data').catch((error) => {
      if (spaDataModule === current) {
        spaDataModule = null
      }
      throw error
    })
    spaDataModule = current
  }
  return spaDataModule
}

type WebRouteHandler<
  P extends Record<string, unknown> = Record<string, unknown>,
> = (
  request: Request,
  context: { params: Promise<P> }
) => Promise<Response> | Response

export interface RouteModule<
  P extends Record<string, unknown> = Record<string, unknown>,
> {
  GET?: WebRouteHandler<P>
  POST?: WebRouteHandler<P>
  PUT?: WebRouteHandler<P>
  PATCH?: WebRouteHandler<P>
  DELETE?: WebRouteHandler<P>
  OPTIONS?: WebRouteHandler<P>
  HEAD?: WebRouteHandler<P>
}

export type RouteModuleLoader<
  P extends Record<string, unknown> = Record<string, unknown>,
> = () => Promise<RouteModule<P>>

const HTTP_METHODS = [
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
] as const

type HttpMethod = (typeof HTTP_METHODS)[number]

function isHttpMethod(method: string): method is HttpMethod {
  return (HTTP_METHODS as readonly string[]).includes(method)
}

/**
 * The `Allow` value for a route module: its methods, HEAD with GET, and
 * OPTIONS, which every route answers. Sorted, as Next.js listed them.
 */
function allowedMethodsFor<P extends Record<string, unknown>>(
  mod: RouteModule<P>
): string {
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

/**
 * Memoizes a dynamic route module loader so each lazy chunk is imported once
 * on first request, concurrent requests share the in-flight promise, and
 * transient import failures clear the cache so subsequent requests can retry.
 */
export function lazyRoute<
  P extends Record<string, unknown> = Record<string, unknown>,
>(loader: RouteModuleLoader<P>): RouteModuleLoader<P> {
  let cached: Promise<RouteModule<P>> | null = null
  return () => {
    if (!cached) {
      let current: Promise<RouteModule<P>>
      try {
        current = Promise.resolve(loader()).catch((error) => {
          if (cached === current) {
            cached = null
          }
          throw error
        })
      } catch (error) {
        return Promise.reject(error)
      }
      cached = current
    }
    return cached
  }
}

async function dispatchRouteModule<P extends Record<string, unknown>>(
  c: Context,
  mod: RouteModule<P>,
  getParams?: (c: Context) => P
): Promise<Response> {
  const method = c.req.method.toUpperCase()
  const params = getParams ? getParams(c) : ({} as P)
  const routeCtx = { params: Promise.resolve(params) }

  if (isHttpMethod(method)) {
    const direct = mod[method]
    if (typeof direct === 'function') {
      return direct(c.req.raw, routeCtx)
    }
    if (method === 'HEAD' && typeof mod.GET === 'function') {
      return headResponse(await mod.GET(c.req.raw, routeCtx))
    }
  }

  return unhandledMethod(method, allowedMethodsFor(mod))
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

function splitTail(pathname: string, prefix: string): string[] {
  const tail = pathname.slice(prefix.length).replace(/^\/+/, '')
  if (!tail) return []
  return tail.split('/').map(safeDecode)
}

/**
 * Every method on `path` goes to `mod`, including ones it has no handler for,
 * so a request never falls through to a later route such as `/api/files/:id`.
 */
function mount<P extends Record<string, unknown>>(
  app: Hono,
  path: string,
  mod: RouteModule<P>,
  getParams?: (c: Context) => P
) {
  app.all(path, (c) => dispatchRouteModule(c, mod, getParams))
}

export function mountLazy<P extends Record<string, unknown>>(
  app: Hono,
  path: string,
  load: RouteModuleLoader<P>,
  getParams?: (c: Context) => P
) {
  app.all(path, async (c) => {
    const mod = await load()
    return dispatchRouteModule(c, mod, getParams)
  })
}

function mountGated<P extends Record<string, unknown>>(
  app: Hono,
  path: string,
  mod: RouteModule<P>,
  guard: (pathname: string) => boolean,
  getParams: (c: Context) => P
) {
  app.all(path, (c: Context, next: Next) => {
    if (!guard(new URL(c.req.raw.url).pathname)) return next()
    return dispatchRouteModule(c, mod, getParams)
  })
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
    if (guard && !guard(new URL(c.req.raw.url).pathname)) return next()
    const method = c.req.method.toUpperCase()
    if (method === 'GET' || method === 'HEAD') return handler(c)
    return unhandledMethod(method, PAGE_METHODS)
  })
}

/**
 * A page that sends the visitor elsewhere: a `307` that no cache keeps,
 * as Next.js answered `redirect()` from a page.
 */
function pageRedirect(location: string): Response {
  return new Response(null, {
    status: 307,
    headers: {
      Location: location,
      'Cache-Control': DOCUMENT_CACHE_CONTROL,
    },
  })
}

async function handleSpaPage(c: Context): Promise<Response> {
  const url = new URL(c.req.raw.url)
  const { loadSpaBootstrap } = await loadSpaDataModule()
  const bootstrap = await loadSpaBootstrap(c.req.raw, url.pathname, url.search)

  if (bootstrap.redirectTo) {
    return pageRedirect(bootstrap.redirectTo)
  }

  if (bootstrap.notFound) {
    return renderNotFoundPage()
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

  return renderSpaShell({
    title: bootstrap.title,
    description: bootstrap.description,
    bootstrap,
    recovery: bootstrap.recovery,
    headExtra: extraMeta.length > 0 ? extraMeta.join('\n') : undefined,
  })
}

/**
 * Registers all 131 Web-Standard route modules (16 hot-path eager routes and
 * 115 code-split lazy routes), internal SPA bootstrap routes, pure server
 * redirects, SPA shell routes, Zero-JS public share pages, and 404 fallback
 * onto `app` in strict precedence order.
 */
export function registerRoutes(app: Hono): void {
  const faviconRoute = lazyRoute(() => import('@/app/api/favicon/route'))
  const oauthProtectedResourceRoute = lazyRoute(
    () =>
      import('@/app/.well-known/oauth-protected-resource/[[...resource]]/route')
  )

  // ── 1. Favicon rewrite ────────────────────────────────────────────────────
  app.all('/favicon.ico', async (c) => {
    const mod = await faviconRoute()
    return dispatchRouteModule(c, mod)
  })

  // ── 2. OAuth / MCP discovery (.well-known) ────────────────────────────────
  mountLazy(
    app,
    '/.well-known/oauth-authorization-server',
    lazyRoute(
      () => import('@/app/.well-known/oauth-authorization-server/route')
    )
  )
  mountLazy(
    app,
    '/.well-known/oauth-protected-resource',
    oauthProtectedResourceRoute,
    () => ({ resource: undefined })
  )
  mountLazy(
    app,
    '/.well-known/oauth-protected-resource/*',
    oauthProtectedResourceRoute,
    (c) => {
      const pathname = new URL(c.req.raw.url).pathname
      const segments = splitTail(
        pathname,
        '/.well-known/oauth-protected-resource/'
      )
      return { resource: segments.length > 0 ? segments : undefined }
    }
  )

  // ── 3. Internal SPA bootstrap JSON endpoint ───────────────────────────────
  page(app, '/_flare/data', async (c) => {
    const url = new URL(c.req.raw.url)
    const targetPath = url.searchParams.get('path') || '/'
    const targetSearch = url.searchParams.get('search') || ''
    const { loadSpaBootstrap } = await loadSpaDataModule()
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

  // ── 4. API routes (/api/**) ───────────────────────────────────────────────
  // Audit
  mount(app, '/api/audit', auditRoute)

  // Auth (specific routes BEFORE [...nextauth] catch-all!)
  mountLazy(
    app,
    '/api/auth/email/cancel-change',
    lazyRoute(() => import('@/app/api/auth/email/cancel-change/route'))
  )
  mountLazy(
    app,
    '/api/auth/email/capabilities',
    lazyRoute(() => import('@/app/api/auth/email/capabilities/route'))
  )
  mountLazy(
    app,
    '/api/auth/email/change',
    lazyRoute(() => import('@/app/api/auth/email/change/route'))
  )
  mountLazy(
    app,
    '/api/auth/email/enroll',
    lazyRoute(() => import('@/app/api/auth/email/enroll/route'))
  )
  mountLazy(
    app,
    '/api/auth/email/request-reset',
    lazyRoute(() => import('@/app/api/auth/email/request-reset/route'))
  )
  mountLazy(
    app,
    '/api/auth/email/resend',
    lazyRoute(() => import('@/app/api/auth/email/resend/route'))
  )
  mountLazy(
    app,
    '/api/auth/email/reset',
    lazyRoute(() => import('@/app/api/auth/email/reset/route'))
  )
  mountLazy(
    app,
    '/api/auth/email/status',
    lazyRoute(() => import('@/app/api/auth/email/status/route'))
  )
  mountLazy(
    app,
    '/api/auth/email/verify',
    lazyRoute(() => import('@/app/api/auth/email/verify/route'))
  )
  mountLazy(
    app,
    '/api/auth/passkeys/options',
    lazyRoute(() => import('@/app/api/auth/passkeys/options/route'))
  )
  mountLazy(
    app,
    '/api/auth/register',
    lazyRoute(() => import('@/app/api/auth/register/route'))
  )
  mountLazy(
    app,
    '/api/auth/registration-status',
    lazyRoute(() => import('@/app/api/auth/registration-status/route'))
  )
  mountLazy(
    app,
    '/api/auth/security/passkeys/options',
    lazyRoute(() => import('@/app/api/auth/security/passkeys/options/route'))
  )
  mountLazy(
    app,
    '/api/auth/security/passkeys/recovery-codes',
    lazyRoute(
      () => import('@/app/api/auth/security/passkeys/recovery-codes/route')
    )
  )
  mountLazy(
    app,
    '/api/auth/security/passkeys/require',
    lazyRoute(() => import('@/app/api/auth/security/passkeys/require/route'))
  )
  mountLazy(
    app,
    '/api/auth/security/passkeys/verify',
    lazyRoute(() => import('@/app/api/auth/security/passkeys/verify/route'))
  )
  mountLazy(
    app,
    '/api/auth/security/passkeys/:id',
    lazyRoute(() => import('@/app/api/auth/security/passkeys/[id]/route')),
    (c) => ({
      id: param(c, 'id'),
    })
  )
  mountLazy(
    app,
    '/api/auth/security/recovery-codes',
    lazyRoute(() => import('@/app/api/auth/security/recovery-codes/route'))
  )
  mountLazy(
    app,
    '/api/auth/security/totp/disable',
    lazyRoute(() => import('@/app/api/auth/security/totp/disable/route'))
  )
  mountLazy(
    app,
    '/api/auth/security/totp/enable',
    lazyRoute(() => import('@/app/api/auth/security/totp/enable/route'))
  )
  mountLazy(
    app,
    '/api/auth/security/totp/setup',
    lazyRoute(() => import('@/app/api/auth/security/totp/setup/route'))
  )
  mountLazy(
    app,
    '/api/auth/security',
    lazyRoute(() => import('@/app/api/auth/security/route'))
  )
  mount(app, '/api/auth/*', authNextAuthRoute, (c) => ({
    nextauth: splitTail(new URL(c.req.raw.url).pathname, '/api/auth/'),
  }))

  // Avatars, Customization, Favicon
  mountLazy(
    app,
    '/api/avatars/:filename',
    lazyRoute(() => import('@/app/api/avatars/[filename]/route')),
    (c) => ({
      filename: param(c, 'filename'),
    })
  )
  mountLazy(
    app,
    '/api/customization/assets',
    lazyRoute(() => import('@/app/api/customization/assets/route'))
  )
  mountLazy(
    app,
    '/api/customization/preferences',
    lazyRoute(() => import('@/app/api/customization/preferences/route'))
  )
  mountLazy(
    app,
    '/api/customization',
    lazyRoute(() => import('@/app/api/customization/route'))
  )
  mountLazy(app, '/api/favicon', faviconRoute)

  // Files (ALL specific routes BEFORE catch-all /api/files/*!)
  mount(app, '/api/files', filesRoute)
  mountLazy(
    app,
    '/api/files/archive',
    lazyRoute(() => import('@/app/api/files/archive/route'))
  )
  mountLazy(
    app,
    '/api/files/chunks',
    lazyRoute(() => import('@/app/api/files/chunks/route'))
  )
  mountLazy(
    app,
    '/api/files/chunks/:uploadId/complete',
    lazyRoute(() => import('@/app/api/files/chunks/[uploadId]/complete/route')),
    (c) => ({ uploadId: param(c, 'uploadId') })
  )
  mountLazy(
    app,
    '/api/files/chunks/:uploadId/part/:partNumber',
    lazyRoute(
      () => import('@/app/api/files/chunks/[uploadId]/part/[partNumber]/route')
    ),
    (c) => ({
      uploadId: param(c, 'uploadId'),
      partNumber: param(c, 'partNumber'),
    })
  )
  mountLazy(
    app,
    '/api/files/chunks/:uploadId',
    lazyRoute(() => import('@/app/api/files/chunks/[uploadId]/route')),
    (c) => ({
      uploadId: param(c, 'uploadId'),
    })
  )
  mount(app, '/api/files/folders', filesFoldersRoute)
  mount(app, '/api/files/tags', filesTagsRoute)
  mount(app, '/api/files/timeline', filesTimelineRoute)
  mount(app, '/api/files/types', filesTypesRoute)
  mountLazy(
    app,
    '/api/files/:id/archive/entry',
    lazyRoute(() => import('@/app/api/files/[id]/archive/entry/route')),
    (c) => ({
      id: param(c, 'id'),
    })
  )
  mountLazy(
    app,
    '/api/files/:id/archive/extract',
    lazyRoute(() => import('@/app/api/files/[id]/archive/extract/route')),
    (c) => ({ id: param(c, 'id') })
  )
  mountLazy(
    app,
    '/api/files/:id/archive/share/entry',
    lazyRoute(() => import('@/app/api/files/[id]/archive/share/entry/route')),
    (c) => ({ id: param(c, 'id') })
  )
  mountLazy(
    app,
    '/api/files/:id/archive/share',
    lazyRoute(() => import('@/app/api/files/[id]/archive/share/route')),
    (c) => ({
      id: param(c, 'id'),
    })
  )
  mountLazy(
    app,
    '/api/files/:id/archive',
    lazyRoute(() => import('@/app/api/files/[id]/archive/route')),
    (c) => ({
      id: param(c, 'id'),
    })
  )
  mount(app, '/api/files/:id/download', filesIdDownloadRoute, (c) => ({
    id: param(c, 'id'),
  }))
  mountLazy(
    app,
    '/api/files/:id/expiry',
    lazyRoute(() => import('@/app/api/files/[id]/expiry/route')),
    (c) => ({
      id: param(c, 'id'),
    })
  )
  mountLazy(
    app,
    '/api/files/:id/name',
    lazyRoute(() => import('@/app/api/files/[id]/name/route')),
    (c) => ({
      id: param(c, 'id'),
    })
  )
  mountLazy(
    app,
    '/api/files/:id/ocr',
    lazyRoute(() => import('@/app/api/files/[id]/ocr/route')),
    (c) => ({
      id: param(c, 'id'),
    })
  )
  mount(app, '/api/files/:id/thumbnail', filesIdThumbnailRoute, (c) => ({
    id: param(c, 'id'),
  }))
  mount(app, '/api/files/:id', filesIdRoute, (c) => ({
    id: param(c, 'id'),
  }))
  mountLazy(
    app,
    '/api/files/*',
    lazyRoute(() => import('@/app/api/files/[...path]/route')),
    (c) => ({
      path: splitTail(new URL(c.req.raw.url).pathname, '/api/files/'),
    })
  )

  // Folders
  mountLazy(
    app,
    '/api/folders/ensure',
    lazyRoute(() => import('@/app/api/folders/ensure/route'))
  )
  mountLazy(
    app,
    '/api/folders/:id',
    lazyRoute(() => import('@/app/api/folders/[id]/route')),
    (c) => ({
      id: param(c, 'id'),
    })
  )
  mountLazy(
    app,
    '/api/folders',
    lazyRoute(() => import('@/app/api/folders/route'))
  )

  // Health, Integrations, Invites
  mount(app, '/api/health', healthRoute)
  mountLazy(
    app,
    '/api/integrations',
    lazyRoute(() => import('@/app/api/integrations/route'))
  )
  mountLazy(
    app,
    '/api/invites/:id',
    lazyRoute(() => import('@/app/api/invites/[id]/route')),
    (c) => ({
      id: param(c, 'id'),
    })
  )
  mountLazy(
    app,
    '/api/invites',
    lazyRoute(() => import('@/app/api/invites/route'))
  )

  // MCP & OAuth
  mountLazy(
    app,
    '/api/mcp/transfer/:ticket/parts/:uploadId/:part',
    lazyRoute(
      () =>
        import('@/app/api/mcp/transfer/[ticket]/parts/[uploadId]/[part]/route')
    ),
    (c) => ({
      ticket: param(c, 'ticket'),
      uploadId: param(c, 'uploadId'),
      part: param(c, 'part'),
    })
  )
  mountLazy(
    app,
    '/api/mcp/transfer/:ticket/parts',
    lazyRoute(() => import('@/app/api/mcp/transfer/[ticket]/parts/route')),
    (c) => ({
      ticket: param(c, 'ticket'),
    })
  )
  mountLazy(
    app,
    '/api/mcp/transfer/:ticket/files/:id',
    lazyRoute(() => import('@/app/api/mcp/transfer/[ticket]/files/[id]/route')),
    (c) => ({
      ticket: param(c, 'ticket'),
      id: param(c, 'id'),
    })
  )
  mountLazy(
    app,
    '/api/mcp/transfer/:ticket',
    lazyRoute(() => import('@/app/api/mcp/transfer/[ticket]/route')),
    (c) => ({
      ticket: param(c, 'ticket'),
    })
  )
  mountLazy(
    app,
    '/api/mcp',
    lazyRoute(() => import('@/app/api/mcp/route'))
  )
  mountLazy(
    app,
    '/api/oauth/authorize/resume',
    lazyRoute(() => import('@/app/api/oauth/authorize/resume/route'))
  )
  mountLazy(
    app,
    '/api/oauth/authorize',
    lazyRoute(() => import('@/app/api/oauth/authorize/route'))
  )
  mountLazy(
    app,
    '/api/oauth/register',
    lazyRoute(() => import('@/app/api/oauth/register/route'))
  )
  mountLazy(
    app,
    '/api/oauth/revoke',
    lazyRoute(() => import('@/app/api/oauth/revoke/route'))
  )
  mountLazy(
    app,
    '/api/oauth/token',
    lazyRoute(() => import('@/app/api/oauth/token/route'))
  )
  mountLazy(
    app,
    '/api/oembed',
    lazyRoute(() => import('@/app/api/oembed/route'))
  )

  // Profile
  mountLazy(
    app,
    '/api/profile/avatar',
    lazyRoute(() => import('@/app/api/profile/avatar/route'))
  )
  mountLazy(
    app,
    '/api/profile/bash',
    lazyRoute(() => import('@/app/api/profile/bash/route'))
  )
  mountLazy(
    app,
    '/api/profile/embed',
    lazyRoute(() => import('@/app/api/profile/embed/route'))
  )
  mountLazy(
    app,
    '/api/profile/export/prepared/download',
    lazyRoute(() => import('@/app/api/profile/export/prepared/download/route'))
  )
  mountLazy(
    app,
    '/api/profile/export/prepared',
    lazyRoute(() => import('@/app/api/profile/export/prepared/route'))
  )
  mountLazy(
    app,
    '/api/profile/export',
    lazyRoute(() => import('@/app/api/profile/export/route'))
  )
  mountLazy(
    app,
    '/api/profile/flameshot',
    lazyRoute(() => import('@/app/api/profile/flameshot/route'))
  )
  mountLazy(
    app,
    '/api/profile/itake',
    lazyRoute(() => import('@/app/api/profile/itake/route'))
  )
  mountLazy(
    app,
    '/api/profile/login-history',
    lazyRoute(() => import('@/app/api/profile/login-history/route'))
  )
  mountLazy(
    app,
    '/api/profile/sessions/:id',
    lazyRoute(() => import('@/app/api/profile/sessions/[id]/route')),
    (c) => ({
      id: param(c, 'id'),
    })
  )
  mountLazy(
    app,
    '/api/profile/sessions',
    lazyRoute(() => import('@/app/api/profile/sessions/route'))
  )
  mountLazy(
    app,
    '/api/profile/sharex',
    lazyRoute(() => import('@/app/api/profile/sharex/route'))
  )
  mountLazy(
    app,
    '/api/profile/spectacle',
    lazyRoute(() => import('@/app/api/profile/spectacle/route'))
  )
  mountLazy(
    app,
    '/api/profile/tips',
    lazyRoute(() => import('@/app/api/profile/tips/route'))
  )
  mountLazy(
    app,
    '/api/profile/upload-token',
    lazyRoute(() => import('@/app/api/profile/upload-token/route'))
  )
  mountLazy(
    app,
    '/api/profile',
    lazyRoute(() => import('@/app/api/profile/route'))
  )

  // Roles & Search
  mountLazy(
    app,
    '/api/roles/:id',
    lazyRoute(() => import('@/app/api/roles/[id]/route')),
    (c) => ({
      id: param(c, 'id'),
    })
  )
  mountLazy(
    app,
    '/api/roles',
    lazyRoute(() => import('@/app/api/roles/route'))
  )
  mountLazy(
    app,
    '/api/search',
    lazyRoute(() => import('@/app/api/search/route'))
  )

  // Settings
  mountLazy(
    app,
    '/api/settings/email/impact',
    lazyRoute(() => import('@/app/api/settings/email/impact/route'))
  )
  mountLazy(
    app,
    '/api/settings/email/retry',
    lazyRoute(() => import('@/app/api/settings/email/retry/route'))
  )
  mountLazy(
    app,
    '/api/settings/email/test',
    lazyRoute(() => import('@/app/api/settings/email/test/route'))
  )
  mountLazy(
    app,
    '/api/settings/email',
    lazyRoute(() => import('@/app/api/settings/email/route'))
  )
  mountLazy(
    app,
    '/api/settings/favicon',
    lazyRoute(() => import('@/app/api/settings/favicon/route'))
  )
  mountLazy(
    app,
    '/api/settings/invites',
    lazyRoute(() => import('@/app/api/settings/invites/route'))
  )
  mountLazy(
    app,
    '/api/settings/maintenance/actions',
    lazyRoute(() => import('@/app/api/settings/maintenance/actions/route'))
  )
  mountLazy(
    app,
    '/api/settings/maintenance/diagnostics',
    lazyRoute(() => import('@/app/api/settings/maintenance/diagnostics/route'))
  )
  mountLazy(
    app,
    '/api/settings/maintenance/scan',
    lazyRoute(() => import('@/app/api/settings/maintenance/scan/route'))
  )
  mountLazy(
    app,
    '/api/settings/maintenance',
    lazyRoute(() => import('@/app/api/settings/maintenance/route'))
  )
  mountLazy(
    app,
    '/api/settings/search-index/live',
    lazyRoute(() => import('@/app/api/settings/search-index/live/route'))
  )
  mountLazy(
    app,
    '/api/settings/search-index',
    lazyRoute(() => import('@/app/api/settings/search-index/route'))
  )
  mountLazy(
    app,
    '/api/settings',
    lazyRoute(() => import('@/app/api/settings/route'))
  )

  // Setup, Storage, Tags, Updates
  mountLazy(
    app,
    '/api/setup/check',
    lazyRoute(() => import('@/app/api/setup/check/route'))
  )
  mountLazy(
    app,
    '/api/setup',
    lazyRoute(() => import('@/app/api/setup/route'))
  )
  mountLazy(
    app,
    '/api/storage/type',
    lazyRoute(() => import('@/app/api/storage/type/route'))
  )
  mountLazy(
    app,
    '/api/tags/:id/apply',
    lazyRoute(() => import('@/app/api/tags/[id]/apply/route')),
    (c) => ({
      id: param(c, 'id'),
    })
  )
  mountLazy(
    app,
    '/api/tags/:id',
    lazyRoute(() => import('@/app/api/tags/[id]/route')),
    (c) => ({
      id: param(c, 'id'),
    })
  )
  mountLazy(
    app,
    '/api/tags',
    lazyRoute(() => import('@/app/api/tags/route'))
  )
  mountLazy(
    app,
    '/api/updates/check',
    lazyRoute(() => import('@/app/api/updates/check/route'))
  )

  // Upload profiles
  mountLazy(
    app,
    '/api/upload-profiles/default',
    lazyRoute(() => import('@/app/api/upload-profiles/default/route'))
  )
  mountLazy(
    app,
    '/api/upload-profiles/:id/export',
    lazyRoute(() => import('@/app/api/upload-profiles/[id]/export/route')),
    (c) => ({ id: param(c, 'id') })
  )
  mountLazy(
    app,
    '/api/upload-profiles/:id',
    lazyRoute(() => import('@/app/api/upload-profiles/[id]/route')),
    (c) => ({
      id: param(c, 'id'),
    })
  )
  mountLazy(
    app,
    '/api/upload-profiles',
    lazyRoute(() => import('@/app/api/upload-profiles/route'))
  )

  // URLs
  mountLazy(
    app,
    '/api/urls/:id',
    lazyRoute(() => import('@/app/api/urls/[id]/route')),
    (c) => ({
      id: param(c, 'id'),
    })
  )
  mountLazy(
    app,
    '/api/urls',
    lazyRoute(() => import('@/app/api/urls/route'))
  )

  // Users
  mountLazy(
    app,
    '/api/users/:id/avatar',
    lazyRoute(() => import('@/app/api/users/[id]/avatar/route')),
    (c) => ({
      id: param(c, 'id'),
    })
  )
  mountLazy(
    app,
    '/api/users/:id/email',
    lazyRoute(() => import('@/app/api/users/[id]/email/route')),
    (c) => ({
      id: param(c, 'id'),
    })
  )
  mountLazy(
    app,
    '/api/users/:id/files/:fileId',
    lazyRoute(() => import('@/app/api/users/[id]/files/[fileId]/route')),
    (c) => ({
      id: param(c, 'id'),
      fileId: param(c, 'fileId'),
    })
  )
  mountLazy(
    app,
    '/api/users/:id/files',
    lazyRoute(() => import('@/app/api/users/[id]/files/route')),
    (c) => ({
      id: param(c, 'id'),
    })
  )
  mountLazy(
    app,
    '/api/users/:id/login',
    lazyRoute(() => import('@/app/api/users/[id]/login/route')),
    (c) => ({
      id: param(c, 'id'),
    })
  )
  mountLazy(
    app,
    '/api/users/:id/sessions',
    lazyRoute(() => import('@/app/api/users/[id]/sessions/route')),
    (c) => ({
      id: param(c, 'id'),
    })
  )
  mountLazy(
    app,
    '/api/users/:id/urls/:urlId',
    lazyRoute(() => import('@/app/api/users/[id]/urls/[urlId]/route')),
    (c) => ({
      id: param(c, 'id'),
      urlId: param(c, 'urlId'),
    })
  )
  mountLazy(
    app,
    '/api/users/:id/urls',
    lazyRoute(() => import('@/app/api/users/[id]/urls/route')),
    (c) => ({
      id: param(c, 'id'),
    })
  )
  mountLazy(
    app,
    '/api/users/:id',
    lazyRoute(() => import('@/app/api/users/[id]/route')),
    (c) => ({
      id: param(c, 'id'),
    })
  )
  mountLazy(
    app,
    '/api/users',
    lazyRoute(() => import('@/app/api/users/route'))
  )

  // ── 5. Short URL redirect (/u/:shortCode) ─────────────────────────────────
  mount(app, '/u/:shortCode', shortUrlRoute, (c) => ({
    shortCode: param(c, 'shortCode'),
  }))

  // ── 6. Pure server redirects ──────────────────────────────────────────────
  page(app, '/', async (c) => {
    if (!(await isSetupComplete())) {
      return pageRedirect(SETUP_PATH)
    }
    const session = await getRequestSession(c.req.raw)
    if (!session?.user) {
      return pageRedirect(SIGN_IN_PATH)
    }
    return pageRedirect('/dashboard')
  })

  page(app, '/setup/email', () => pageRedirect(getSetupResumePath('email')))

  // ── 7. SPA shell routes (/setup, /auth/*, /dashboard, /dashboard/*) ───────
  page(app, '/setup', handleSpaPage)
  page(app, '/auth/*', handleSpaPage)
  page(app, '/dashboard', handleSpaPage)
  page(app, '/dashboard/*', handleSpaPage)

  // ── 8. Zero-JS shared folder routes (/s/folders/*) ────────────────────────
  page(app, '/s/folders/:token', (c) =>
    renderSharedFolderPage(c.req.raw, { token: param(c, 'token') })
  )
  page(app, '/s/folders/:token/files/:fileId', (c) =>
    renderSharedFolderFilePage(c.req.raw, {
      token: param(c, 'token'),
      fileId: param(c, 'fileId'),
    })
  )

  // ── 9. Public file routes (AFTER all reserved prefixes, gated by guard) ───
  const fileParams = (c: Context) => ({
    userUrlId: param(c, 'userUrlId'),
    filename: param(c, 'filename'),
  })

  mountGated(
    app,
    '/:userUrlId/:filename/direct',
    rawDirectRoute,
    isFileUrlPath,
    fileParams
  )
  mountGated(
    app,
    '/:userUrlId/:filename/embed',
    rawEmbedRoute,
    isFileUrlPath,
    fileParams
  )
  mountGated(
    app,
    '/:userUrlId/:filename/media',
    rawMediaRoute,
    isFileUrlPath,
    fileParams
  )
  mountGated(
    app,
    '/:userUrlId/:filename/raw',
    rawFileRoute,
    isFileUrlPath,
    fileParams
  )

  // Zero-JS public file share page
  page(
    app,
    '/:userUrlId/:filename',
    (c) => renderFileSharePage(c.req.raw, fileParams(c)),
    isSharePagePath
  )

  // ── 10. 404 fallback ──────────────────────────────────────────────────────
  app.notFound(() => renderNotFoundPage())
}
