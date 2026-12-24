import { type RouteModule, lazyRoute, mountLazy } from '@/server/routes'
import { Hono } from 'hono'
import { describe, expect, it, vi } from 'vitest'

import {
  getRequestContext,
  getRequestCookie,
  withRequestContext,
} from '@/lib/runtime/request-scope'

describe('lazyRoute', () => {
  it('defers execution until first call and memoizes the resolved module', async () => {
    const mod: RouteModule = {
      GET: () => new Response('ok'),
    }
    const loader = vi.fn(async () => mod)
    const cached = lazyRoute(loader)

    expect(loader).not.toHaveBeenCalled()

    const first = await cached()
    const second = await cached()

    expect(first).toBe(mod)
    expect(second).toBe(mod)
    expect(loader).toHaveBeenCalledTimes(1)
  })

  it('shares a single in-flight promise across concurrent callers', async () => {
    const mod: RouteModule = {
      POST: () => new Response('created', { status: 201 }),
    }
    let resolveLoader!: (value: RouteModule) => void
    const loader = vi.fn(
      () =>
        new Promise<RouteModule>((resolve) => {
          resolveLoader = resolve
        })
    )
    const cached = lazyRoute(loader)

    const p1 = cached()
    const p2 = cached()
    expect(loader).toHaveBeenCalledTimes(1)

    resolveLoader(mod)
    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1).toBe(mod)
    expect(r2).toBe(mod)
  })

  it('clears the cache after an async rejection so subsequent calls retry', async () => {
    const mod: RouteModule = {
      GET: () => new Response('recovered'),
    }
    const loader = vi
      .fn<() => Promise<RouteModule>>()
      .mockRejectedValueOnce(new Error('transient chunk load failure'))
      .mockResolvedValueOnce(mod)

    const cached = lazyRoute(loader)

    await expect(cached()).rejects.toThrow('transient chunk load failure')
    await expect(cached()).resolves.toBe(mod)
    expect(loader).toHaveBeenCalledTimes(2)
  })

  it('does not poison the cache when the loader throws synchronously', async () => {
    const mod: RouteModule = {
      GET: () => new Response('ok'),
    }
    let attempt = 0
    const loader = vi.fn(() => {
      attempt += 1
      if (attempt === 1) {
        throw new Error('sync load failure')
      }
      return Promise.resolve(mod)
    })

    const cached = lazyRoute(loader)

    await expect(cached()).rejects.toThrow('sync load failure')
    await expect(cached()).resolves.toBe(mod)
    expect(loader).toHaveBeenCalledTimes(2)
  })
})

describe('mountLazy', () => {
  it('delegates supported HTTP methods with resolved route params', async () => {
    const app = new Hono()
    const loader = vi.fn(async (): Promise<RouteModule<{ id: string }>> => ({
      GET: async (_req, { params }) =>
        Response.json({ method: 'GET', ...(await params) }),
      POST: async (_req, { params }) =>
        Response.json({ method: 'POST', ...(await params) }, { status: 201 }),
      PUT: async (_req, { params }) =>
        Response.json({ method: 'PUT', ...(await params) }),
      PATCH: async (_req, { params }) =>
        Response.json({ method: 'PATCH', ...(await params) }),
      DELETE: async (_req, { params }) =>
        Response.json({ method: 'DELETE', ...(await params) }),
      OPTIONS: () =>
        new Response(null, { status: 204, headers: { 'X-Preflight': '1' } }),
    }))

    mountLazy(app, '/api/items/:id', lazyRoute(loader), (c) => ({
      id: c.req.param('id') ?? '',
    }))

    expect(loader).not.toHaveBeenCalled()

    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const) {
      const res = await app.request(`http://localhost/api/items/item-42`, {
        method,
      })
      expect(await res.json()).toEqual({ method, id: 'item-42' })
    }

    const optRes = await app.request('http://localhost/api/items/item-42', {
      method: 'OPTIONS',
    })
    expect(optRes.status).toBe(204)
    expect(optRes.headers.get('X-Preflight')).toBe('1')
    expect(loader).toHaveBeenCalledTimes(1)
  })

  it('falls back HEAD to GET, strips body, cancels stream, and preserves headers', async () => {
    const app = new Hono()
    let cancelled = false

    mountLazy(
      app,
      '/api/resource',
      lazyRoute(async () => ({
        GET: () => {
          const stream = new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('hello payload'))
            },
            cancel() {
              cancelled = true
            },
          })
          return new Response(stream, {
            status: 200,
            headers: {
              'Content-Type': 'text/plain',
              'X-Custom': 'yes',
            },
          })
        },
      }))
    )

    const headRes = await app.request('http://localhost/api/resource', {
      method: 'HEAD',
    })
    expect(headRes.status).toBe(200)
    expect(headRes.headers.get('Content-Type')).toBe('text/plain')
    expect(headRes.headers.get('X-Custom')).toBe('yes')
    expect(await headRes.text()).toBe('')
    expect(cancelled).toBe(true)
  })

  it('prefers an explicit HEAD export over GET fallback when defined', async () => {
    const app = new Hono()
    const getSpy = vi.fn(() => new Response('body'))
    const headSpy = vi.fn(
      () =>
        new Response(null, { status: 200, headers: { 'X-Head': 'explicit' } })
    )

    mountLazy(
      app,
      '/api/explicit-head',
      lazyRoute(async () => ({ GET: getSpy, HEAD: headSpy }))
    )

    const res = await app.request('http://localhost/api/explicit-head', {
      method: 'HEAD',
    })
    expect(res.status).toBe(200)
    expect(res.headers.get('X-Head')).toBe('explicit')
    expect(headSpy).toHaveBeenCalledTimes(1)
    expect(getSpy).not.toHaveBeenCalled()
  })

  it('returns 405 Method Not Allowed with accurate Allow header for unsupported methods', async () => {
    const app = new Hono()
    mountLazy(
      app,
      '/api/read-only',
      lazyRoute(async () => ({
        GET: () => new Response('ok'),
        OPTIONS: () => new Response(null, { status: 204 }),
      }))
    )
    mountLazy(
      app,
      '/api/write-only',
      lazyRoute(async () => ({
        POST: () => new Response('created', { status: 201 }),
      }))
    )

    const postReadOnly = await app.request('http://localhost/api/read-only', {
      method: 'POST',
    })
    expect(postReadOnly.status).toBe(405)
    expect(postReadOnly.headers.get('Allow')).toBe('GET, HEAD, OPTIONS')

    const getWriteOnly = await app.request('http://localhost/api/write-only', {
      method: 'GET',
    })
    expect(getWriteOnly.status).toBe(405)
    expect(getWriteOnly.headers.get('Allow')).toBe('OPTIONS, POST')

    const headWriteOnly = await app.request('http://localhost/api/write-only', {
      method: 'HEAD',
    })
    expect(headWriteOnly.status).toBe(405)
    expect(headWriteOnly.headers.get('Allow')).toBe('OPTIONS, POST')
  })

  it('preserves RequestContext across async lazy module loading', async () => {
    const app = new Hono()
    app.use('*', async (c, next) => {
      await withRequestContext(c.req.raw, undefined, () => next())
    })

    mountLazy(
      app,
      '/api/ctx',
      lazyRoute(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5))
        return {
          GET: () =>
            Response.json({
              hasContext: Boolean(getRequestContext()),
              sessionCookie: getRequestCookie('flare_session') ?? null,
            }),
        }
      })
    )

    const res = await app.request('http://localhost/api/ctx', {
      headers: { Cookie: 'flare_session=abc123' },
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      hasContext: true,
      sessionCookie: 'abc123',
    })
  })

  it('recovers on retry after a transient chunk load failure', async () => {
    const app = new Hono()
    app.onError((_err, c) => c.json({ error: 'load failed' }, 500))

    let attempts = 0
    mountLazy(
      app,
      '/api/flaky',
      lazyRoute(async () => {
        attempts += 1
        if (attempts === 1) {
          throw new Error('temporary failure')
        }
        return { GET: () => Response.json({ ok: true, attempts }) }
      })
    )

    const first = await app.request('http://localhost/api/flaky')
    expect(first.status).toBe(500)

    const second = await app.request('http://localhost/api/flaky')
    expect(second.status).toBe(200)
    expect(await second.json()).toEqual({ ok: true, attempts: 2 })
  })
})
