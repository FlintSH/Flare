import { Hono } from 'hono'

import { canonicalPathRedirect } from '@/lib/http/canonical-path'
import { headResponse } from '@/lib/http/head'
import { loggers } from '@/lib/logger'

import { renderServerErrorPage } from './html/error-page'
import { applySecurityHeaders, createServerMiddleware } from './middleware'
import { registerRoutes } from './routes'

function isApiPath(pathname: string) {
  return pathname.startsWith('/api/') || pathname.startsWith('/_flare/')
}

/**
 * Creates Flare's Hono application with request-context middleware, security
 * headers, static assets, all 128 Web-Standard route handlers, SPA shell
 * routes, and Zero-JS public share pages.
 */
export function createApp(): Hono {
  const app = new Hono()

  // Before anything else reads the path: `/dashboard/` and `/api/files//x`
  // move to the one address each route has.
  app.use('*', async (c, next) => {
    const redirect = canonicalPathRedirect(c.req.raw)
    if (redirect) {
      c.res = applySecurityHeaders(new URL(c.req.raw.url).pathname, redirect)
      return
    }
    await next()
    // Hono answers HEAD with the GET response's headers and drops its body.
    // Declare the length GET sends, and stop a stream behind the body.
    if (c.req.raw.method === 'HEAD') c.res = await headResponse(c.res)
  })

  app.use('*', createServerMiddleware())

  app.onError(async (error, c) => {
    const pathname = new URL(c.req.raw.url).pathname
    loggers.api.error(
      `Unhandled server error on ${c.req.method} ${pathname}`,
      error
    )

    const response = isApiPath(pathname)
      ? Response.json(
          { error: 'Internal server error' },
          { status: 500, headers: { 'Cache-Control': 'private, no-store' } }
        )
      : await renderServerErrorPage(c.req.raw).catch(
          () =>
            new Response('Internal server error', {
              status: 500,
              headers: {
                'Content-Type': 'text/plain; charset=utf-8',
                'Cache-Control': 'private, no-store',
              },
            })
        )

    return applySecurityHeaders(pathname, response)
  })

  registerRoutes(app)
  return app
}
