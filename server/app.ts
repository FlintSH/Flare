import { Hono } from 'hono'

import { canonicalPathRedirect } from '@/lib/http/canonical-path'
import { compressResponse } from '@/lib/http/compression'
import { headResponse } from '@/lib/http/head'
import { loggers } from '@/lib/logger'

import { renderServerErrorPage } from './html/error-page'
import { applySecurityHeaders, createServerMiddleware } from './middleware'
import { registerRoutes } from './routes'

function isApiPath(pathname: string) {
  return pathname.startsWith('/api/') || pathname.startsWith('/_flare/')
}

/** A path as the log may hold it. A transfer URL works for whoever has it. */
const loggedPath = (pathname: string) =>
  pathname.replace(/^(\/api\/mcp\/transfer\/)[^/]+/, '$1...')

/**
 * Creates Flare's Hono application with request-context middleware, security
 * headers, static assets, all 131 Web-Standard route handlers, SPA shell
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

  // Every answer leaves through here: pages and JSON go out gzipped to a
  // client that accepts it, as Next.js sent pages.
  app.use('*', async (c, next) => {
    await next()
    const response = await compressResponse(c.req.raw, c.res)
    if (response === c.res) return
    // Hono copies the previous answer's headers onto a new one, which would
    // put back the uncompressed Content-Length.
    c.res = undefined
    c.res = response
  })

  app.use('*', createServerMiddleware())

  app.onError(async (error, c) => {
    const pathname = new URL(c.req.raw.url).pathname
    loggers.api.error(
      `Unhandled server error on ${c.req.method} ${loggedPath(pathname)}`,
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
