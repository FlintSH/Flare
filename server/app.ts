import { Hono } from 'hono'
import type { Params, Result, Router } from 'hono/router'
import { TrieRouter } from 'hono/router/trie-router'

import { canonicalPathRedirect } from '@/lib/http/canonical-path'
import { compressResponse } from '@/lib/http/compression'
import { headResponse } from '@/lib/http/head'
import { failureAnswer } from '@/lib/http/prisma'
import { requestPathname } from '@/lib/http/request'
import { loggers } from '@/lib/logger'
import { withRequestContext } from '@/lib/runtime/request-scope'

import { responseSentCheck } from './connections'
import {
  applySecurityHeaders,
  evaluatePageMiddleware,
  shouldRunPageMiddleware,
} from './middleware'
import { registerRoutes } from './routes'
import { serveStaticAsset } from './static'

const EMPTY_PARAMS: Params = Object.freeze(Object.create(null))

/**
 * O(1) lookup for unguarded static `ALL` routes (which in Flare always answer
 * every HTTP method without calling `next()`), falling back to `TrieRouter`
 * for parameterized, wildcard, or multi-handler routes.
 */
class HybridRouter<T> implements Router<T> {
  name = 'HybridRouter'
  private readonly fallback = new TrieRouter<T>()
  private readonly globalHandlers: [T, Params][] = []
  private readonly staticResults = new Map<string, Result<T>>()
  private readonly seenStaticPaths = new Set<string>()
  private hasNonGlobal = false

  add(method: string, path: string, handler: T): void {
    const isGlobalWildcard = method === 'ALL' && (path === '*' || path === '/*')
    if (isGlobalWildcard) {
      this.fallback.add(method, path, handler)
      if (!this.hasNonGlobal) {
        this.globalHandlers.push([handler, EMPTY_PARAMS])
      } else {
        this.staticResults.clear()
      }
      return
    }

    const isStatic =
      !path.includes(':') &&
      !path.includes('*') &&
      !path.includes('?') &&
      !path.includes('{')
    const canFastPath =
      method === 'ALL' &&
      isStatic &&
      !this.seenStaticPaths.has(path) &&
      this.fallback.match('GET', path)[0].length === this.globalHandlers.length

    this.fallback.add(method, path, handler)
    this.hasNonGlobal = true

    if (isStatic) {
      this.seenStaticPaths.add(path)
      if (canFastPath) {
        this.staticResults.set(path, [
          [...this.globalHandlers, [handler, EMPTY_PARAMS]],
        ])
      } else {
        this.staticResults.delete(path)
      }
    }
  }

  match(method: string, path: string): Result<T> {
    const hit = this.staticResults.get(path)
    if (hit) return hit
    return this.fallback.match(method, path)
  }
}

function isApiPath(pathname: string) {
  return pathname.startsWith('/api/') || pathname.startsWith('/_flare/')
}

export function createApp(): Hono {
  // Hono's default first tries a router that can't hold Flare's routes, then
  // ends up with TrieRouter; HybridRouter keeps TrieRouter as fallback while
  // resolving static routes in O(1).
  const app = new Hono({ router: new HybridRouter() })

  // Unified root middleware: canonicalize path, serve static assets, enforce
  // page auth redirects, run routes in RequestContext, stamp security headers
  // in place, compress eligible responses, and finalize HEAD responses.
  app.use('*', async (c, next) => {
    const rawRequest = c.req.raw
    // Without a Host header that is a host, Bun hands on a URL nothing can
    // read.
    if (!URL.canParse(rawRequest.url))
      return new Response(null, { status: 400 })
    const pathname = requestPathname(rawRequest)

    // Before anything else reads the path: `/dashboard/` and `/api/files//x`
    // move to the one address each route has.
    const canonicalRedirect = canonicalPathRedirect(rawRequest, pathname)
    if (canonicalRedirect) {
      applySecurityHeaders(pathname, canonicalRedirect)
      c.res = canonicalRedirect
      return
    }

    // Serve built Vite assets and public files before page middleware.
    if (rawRequest.method === 'GET' || rawRequest.method === 'HEAD') {
      const staticPending = serveStaticAsset(rawRequest, pathname)
      if (staticPending !== null) {
        const staticResponse = await staticPending
        if (staticResponse) {
          applySecurityHeaders(pathname, staticResponse)
          let finalRes = await compressResponse(rawRequest, staticResponse)
          if (rawRequest.method === 'HEAD')
            finalRes = await headResponse(finalRes)
          c.res = finalRes
          return
        }
      }
    }

    if (shouldRunPageMiddleware(pathname)) {
      const authRedirect = await evaluatePageMiddleware(rawRequest, pathname)
      if (authRedirect) {
        applySecurityHeaders(pathname, authRedirect)
        let finalRes = await compressResponse(rawRequest, authRedirect)
        if (rawRequest.method === 'HEAD')
          finalRes = await headResponse(finalRes)
        c.res = finalRes
        return
      }
    }

    // `c.env` is the Bun server, which knows the request it was handed.
    const responseSent = responseSentCheck(c.env, rawRequest)
    await withRequestContext(rawRequest, responseSent, next)

    const original = c.res
    if (original) {
      applySecurityHeaders(pathname, original)
      const compressed = compressResponse(rawRequest, original)
      let finalRes =
        compressed instanceof Promise ? await compressed : compressed
      // Hono answers HEAD with the GET response's headers and drops its body.
      // Declare the length GET sends, and stop a stream behind the body.
      if (rawRequest.method === 'HEAD') finalRes = await headResponse(finalRes)
      if (finalRes !== original) {
        // Hono copies the previous answer's headers onto a new one, which would
        // put back the uncompressed Content-Length.
        c.res = undefined
        c.res = finalRes
      }
    }
  })

  app.onError(async (error, c) => {
    const pathname = requestPathname(c.req.raw)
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
      : await import('./html/error-page')
          .then(({ renderServerErrorPage }) =>
            renderServerErrorPage(c.req.raw, { status, headers })
          )
          .catch(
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
