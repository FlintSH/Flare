import { Hono } from 'hono'

import { loggers } from '@/lib/logger'

import { applySecurityHeaders, createServerMiddleware } from './middleware'
import { registerRoutes } from './routes'

/**
 * Creates Flare's Hono application with request-context middleware, security
 * headers, static assets, all 128 Web-Standard route handlers, SPA shell
 * routes, and Zero-JS public share pages.
 */
export function createApp(): Hono {
  const app = new Hono()

  app.use('*', createServerMiddleware())

  app.onError((error, c) => {
    const pathname = new URL(c.req.raw.url).pathname
    loggers.api.error(
      `Unhandled server error on ${c.req.method} ${pathname}`,
      error
    )

    const response =
      pathname.startsWith('/api/') || pathname.startsWith('/_flare/')
        ? Response.json(
            { error: 'Internal server error' },
            { status: 500, headers: { 'Cache-Control': 'private, no-store' } }
          )
        : new Response('Internal server error', {
            status: 500,
            headers: {
              'Content-Type': 'text/plain; charset=utf-8',
              'Cache-Control': 'private, no-store',
            },
          })

    return applySecurityHeaders(pathname, response)
  })

  registerRoutes(app)
  return app
}
