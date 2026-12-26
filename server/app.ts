import { Hono } from 'hono'
import { TrieRouter } from 'hono/router/trie-router'

import { canonicalPathRedirect } from '@/lib/http/canonical-path'
import { compressResponse } from '@/lib/http/compression'
import { headResponse } from '@/lib/http/head'
import { failureAnswer } from '@/lib/http/prisma'
import { loggers } from '@/lib/logger'

import { renderServerErrorPage } from './html/error-page'
import { applySecurityHeaders, createServerMiddleware } from './middleware'
import { registerRoutes } from './routes'

function isApiPath(pathname: string) {
  return pathname.startsWith('/api/') || pathname.startsWith('/_flare/')
}

export function createApp(): Hono {
  // Hono's default first tries a router that can't hold Flare's routes, then
  // ends up with this one.
  const app = new Hono({ router: new TrieRouter() })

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
  // client that accepts it.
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
      `Unhandled server error on ${c.req.method} ${pathname}`,
      error
    )

    const { status, headers } = failureAnswer(error)
    const response = isApiPath(pathname)
      ? Response.json(
          { error: 'Internal server error' },
          {
            status,
            headers: { ...headers, 'Cache-Control': 'private, no-store' },
          }
        )
      : await renderServerErrorPage(c.req.raw, { status, headers }).catch(
          () =>
            new Response('Internal server error', {
              status,
              headers: {
                ...headers,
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
