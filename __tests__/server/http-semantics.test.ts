import { createApp } from '@/server/app'
import { Prisma } from '@prisma/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { configureAuditWriter } from '@/lib/audit'
import { canonicalPath } from '@/lib/http/canonical-path'
import { CORS_ENV } from '@/lib/http/cors'
import { DOCUMENT_CACHE_CONTROL } from '@/lib/http/document'
import { headResponse } from '@/lib/http/head'
import { loggers } from '@/lib/logger'

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  findFile: vi.fn(),
  session: vi.fn(),
}))

vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    user: { findFirst: mocks.findFirst, findUnique: async () => null },
    file: { findFirst: mocks.findFile, findUnique: mocks.findFile },
    vaultFolder: { findUnique: async () => null },
  },
}))
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  getAccessSession: async () => null,
}))
vi.mock('@/lib/auth/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/server')>()),
  getServerSession: mocks.session,
}))
vi.mock('@/lib/storage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/storage')>()),
  getStorageProvider: async () => ({ kind: 'local' }),
}))
vi.mock('@/lib/config', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/config')>()
  const getConfig = async () => original.DEFAULT_CONFIG
  return { ...original, getConfig, getConfigOrDefaults: getConfig }
})

const outage = new Prisma.PrismaClientInitializationError(
  "Can't reach database server at `db:5432`",
  '6.19.3',
  'P1001'
)
const SITE = 'https://app.example.com'
const app = createApp()
const send = (path: string, init?: RequestInit) =>
  app.request(`http://localhost${path}`, init)

beforeEach(() => {
  vi.clearAllMocks()
  configureAuditWriter(vi.fn())
  mocks.findFirst.mockResolvedValue({ id: 'admin' })
  mocks.findFile.mockResolvedValue(null)
  mocks.session.mockResolvedValue(null)
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('one address per route', () => {
  it('moves a trailing or doubled slash with a 308, keeping the query', async () => {
    for (const [path, location] of [
      ['/dashboard/', '/dashboard'],
      ['/dashboard/settings/', '/dashboard/settings'],
      ['/api/files/?page=2&q=a%2Fb', '/api/files?page=2&q=a%2Fb'],
      ['/api//files', '/api/files'],
      ['//dashboard//', '/dashboard'],
      ['/api/mcp/', '/api/mcp'],
      [
        '/.well-known/oauth-authorization-server/',
        '/.well-known/oauth-authorization-server',
      ],
      ['/owner/file.txt/', '/owner/file.txt'],
      // Never a protocol-relative address that names another host.
      ['//evil.example/', '/evil.example'],
    ]) {
      const response = await send(path)
      expect(response.status, path).toBe(308)
      expect(response.headers.get('location'), path).toBe(location)
      expect(response.headers.get('content-type')).toBe(
        'text/plain; charset=utf-8'
      )
      expect(response.headers.get('x-content-type-options')).toBe('nosniff')
      expect(await response.text()).toBe(location)
    }
  })

  it('keeps the method and body, so an API client that adds a slash still arrives', async () => {
    const response = await send('/api/files/', {
      method: 'POST',
      body: 'x',
    })
    expect(response.status).toBe(308)
    expect(response.headers.get('location')).toBe('/api/files')
  })

  it('leaves canonical paths alone', () => {
    for (const path of ['/', '/dashboard', '/api/files', '/owner/a.txt'])
      expect(canonicalPath(path)).toBeNull()
    expect(canonicalPath('///')).toBe('/')
  })
})

describe('addresses with a null byte', () => {
  it('are missing, and nothing looks them up', async () => {
    for (const [type, paths] of [
      [
        'text/html; charset=utf-8',
        [
          '/owner/a%00.txt',
          '/owner/%00',
          '/s/folders/abcdefghijklmnopqrstuvwx/files/a%00',
        ],
      ],
      [
        'application/json',
        [
          '/owner/a%00.txt/raw',
          '/owner/a%00.txt/direct',
          '/owner/a%00.txt/media',
          '/owner/a%00.txt/embed',
          '/u/a%00',
          '/api/files/owner/a%00.txt',
          '/api/files/a%00/download',
          '/api/files/a%00/thumbnail',
          '/api/files/a%00/ocr',
          '/api/files/a%00/archive/share/entry',
          '/api/users/a%00/files',
        ],
      ],
    ] as const)
      for (const path of paths) {
        const response = await send(path)
        expect(response.status, path).toBe(404)
        expect(response.headers.get('content-type'), path).toBe(type)
        expect(response.headers.get('x-content-type-options')).toBe('nosniff')
      }
    expect(mocks.findFile).not.toHaveBeenCalled()
  })

  it('leaves other encoded names alone, even one spelled "%00"', async () => {
    for (const [path, name] of [
      ['/owner/a%2500.txt/raw', 'a%00.txt'],
      ['/owner/100%25.txt/raw', '100%.txt'],
      ['/owner/caf%C3%A9%20%E6%97%A5.txt/raw', 'café 日.txt'],
    ]) {
      expect((await send(path)).status, path).toBe(404)
      expect(mocks.findFile).toHaveBeenCalledWith(
        expect.objectContaining({ where: { urlPath: `/owner/${name}` } })
      )
    }
  })
})

describe('a Host header that is not a host', () => {
  it('is refused, and fills no error log', async () => {
    const logged = vi.spyOn(loggers.api, 'error')
    // The addresses Bun gives such requests, which no constructor accepts.
    for (const url of [
      '/api/health',
      '/owner/file.txt',
      'http://a:99999/dashboard',
      'http://[::1/api/files',
    ]) {
      const request = new Request('http://localhost/')
      Object.defineProperty(request, 'url', { value: url })
      expect((await app.fetch(request)).status, url).toBe(400)
    }
    expect(logged).not.toHaveBeenCalled()
  })
})

describe('methods a route has no handler for', () => {
  it('answers OPTIONS with 204 and the methods the route has', async () => {
    for (const [path, allow] of [
      ['/api/files/tags', 'GET, HEAD, OPTIONS, PATCH'],
      ['/api/files/folders', 'OPTIONS, POST'],
      ['/api/files/file-1', 'DELETE, OPTIONS, PATCH'],
      ['/auth/login', 'GET, HEAD, OPTIONS'],
      ['/s/folders/token', 'GET, HEAD, OPTIONS'],
      ['/owner/file.txt', 'GET, HEAD, OPTIONS'],
    ]) {
      const response = await send(path, { method: 'OPTIONS' })
      expect(response.status, path).toBe(204)
      expect(response.headers.get('allow'), path).toBe(allow)
    }
  })

  it('answers other methods with 405 instead of trying a later route', async () => {
    // Before, these reached /api/files/:id or the /api/files/* file route.
    for (const [method, path, allow] of [
      ['PATCH', '/api/files/folders', 'OPTIONS, POST'],
      ['GET', '/api/files/folders', 'OPTIONS, POST'],
      ['DELETE', '/api/files/timeline', 'GET, HEAD, OPTIONS'],
      ['PATCH', '/api/files/types', 'GET, HEAD, OPTIONS'],
      ['DELETE', '/api/files/tags', 'GET, HEAD, OPTIONS, PATCH'],
      ['GET', '/api/files/file-1', 'DELETE, OPTIONS, PATCH'],
      ['PUT', '/api/files', 'GET, HEAD, OPTIONS, POST'],
      ['POST', '/auth/login', 'GET, HEAD, OPTIONS'],
      ['DELETE', '/s/folders/token', 'GET, HEAD, OPTIONS'],
      ['POST', '/owner/file.txt', 'GET, HEAD, OPTIONS'],
    ]) {
      const response = await send(path, { method })
      expect(response.status, `${method} ${path}`).toBe(405)
      expect(response.headers.get('allow'), `${method} ${path}`).toBe(allow)
    }
  })

  it('leaves a route’s own CORS preflight as it was', async () => {
    vi.stubEnv(CORS_ENV, SITE)
    const preflight = (path: string, method: string) =>
      send(path, {
        method: 'OPTIONS',
        headers: { Origin: SITE, 'Access-Control-Request-Method': method },
      })

    const files = await preflight('/api/files', 'POST')
    expect(files.status).toBe(204)
    expect(files.headers.get('access-control-allow-origin')).toBe(SITE)
    expect(files.headers.get('access-control-allow-methods')).toContain('POST')
    expect(files.headers.get('allow')).toBeNull()

    const timeline = await preflight('/api/files/timeline', 'GET')
    expect(timeline.headers.get('access-control-allow-origin')).toBe(SITE)

    // A session-only route grants no other site.
    const tags = await preflight('/api/files/tags', 'GET')
    expect(tags.status).toBe(204)
    expect(tags.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('lets other sites read file content and its range, even when it is missing', async () => {
    vi.stubEnv(CORS_ENV, SITE)
    for (const path of [
      '/owner/file.txt/raw',
      '/owner/a%00.txt/raw',
      '/owner/file.txt/direct',
      '/api/files/owner/file.txt',
      '/api/files/file-1/download',
      '/api/files/file-1/thumbnail',
      '/api/files/file-1/ocr',
    ]) {
      const preflight = await send(path, {
        method: 'OPTIONS',
        headers: { Origin: SITE, 'Access-Control-Request-Method': 'GET' },
      })
      const read = await send(path, { headers: { Origin: SITE } })
      for (const { headers } of [preflight, read])
        expect(headers.get('access-control-allow-origin'), path).toBe(SITE)
      expect(read.headers.get('access-control-expose-headers'), path).toContain(
        'Content-Range'
      )
    }
  })
})

describe("a file's content address", () => {
  const routes = ['archive', 'download', 'expiry', 'name', 'ocr', 'thumbnail']

  it('finds the file when its name is also a route under a file ID', async () => {
    for (const name of routes) {
      mocks.findFile.mockClear()
      const response = await send(`/api/files/abc12/${name}`)
      expect(response.status, name).toBe(404)
      expect(JSON.stringify(mocks.findFile.mock.calls), name).toContain(
        `/abc12/${name}`
      )
    }
  })

  it('leaves those routes to file IDs', async () => {
    const id = 'cm0000000000000000000000a'
    for (const name of routes) {
      await send(`/api/files/${id}/${name}`)
      expect(JSON.stringify(mocks.findFile.mock.calls), name).not.toContain(
        `/${id}/${name}`
      )
    }
    expect((await send(`/api/files/${id}/name`)).status).toBe(405)
  })
})

describe('a share link opened by a link-preview fetcher', () => {
  const DISCORD = 'Mozilla/5.0 (compatible; Discordbot/2.0)'
  const open = (path: string, userAgent: string) =>
    send(path, { headers: { 'User-Agent': userAgent } })
  // Only the preview route varies by who asks; the file is missing either way.
  const isPreview = (response: Response) =>
    response.headers.get('vary') === 'User-Agent'

  it("gets the file's preview, also for a file named like a route", async () => {
    for (const name of ['photo.png', 'readme', 'raw', 'direct', 'embed']) {
      const response = await open(`/abc12/${name}`, DISCORD)
      expect(response.status, name).toBe(404)
      expect(isPreview(response), name).toBe(true)
    }
  })

  it("gets a file's own routes as anyone does", async () => {
    for (const route of ['raw', 'direct', 'media'])
      expect(
        isPreview(await open(`/abc12/photo.png/${route}`, DISCORD)),
        route
      ).toBe(false)
  })

  it('is no browser, in-app browser or search engine', async () => {
    for (const agent of [
      'Mozilla/5.0 Firefox/131.0',
      'Mozilla/5.0 (iPhone) Mobile/15E148 Twitter for iPhone/10.50',
      'Mozilla/5.0 (Linux; Android 14) Chrome/126.0 Mobile Safari/537.36 LinkedInApp',
      'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    ]) {
      const response = await open('/abc12/photo.png', agent)
      expect(isPreview(response), agent).toBe(false)
      expect(response.headers.get('content-type'), agent).toMatch(/^text\/html/)
    }
  })

  it('is sent from an app page to sign in', async () => {
    const response = await open('/dashboard/files', DISCORD)
    expect(response.status).toBe(307)
    expect(response.headers.get('location')).toBe('/auth/login')
  })
})

describe('cache headers on pages', () => {
  // A CDN that caches by file extension keeps a 404 under a .png address
  // unless the answer says not to: a file made public later stayed 404.
  it('keeps every not-found answer on a file or folder address out of caches', async () => {
    for (const path of [
      '/owner/missing.png',
      '/nobody/clip.mp4',
      '/s/folders/no-such-token',
      '/api/no-such-route',
    ]) {
      const response = await send(path)
      expect(response.status, path).toBe(404)
      expect(response.headers.get('content-type'), path).toBe(
        'text/html; charset=utf-8'
      )
      expect(response.headers.get('cache-control'), path).toBe(
        DOCUMENT_CACHE_CONTROL
      )
    }
  })

  it('sends a page elsewhere with a 307 no cache keeps', async () => {
    const response = await send('/setup')
    expect(response.status).toBe(307)
    expect(response.headers.get('location')).toMatch(/^\/auth\/login\?/)
    expect(response.headers.get('cache-control')).toBe(DOCUMENT_CACHE_CONTROL)
  })
})

describe('server errors', () => {
  it('shows the Flare error page on a page path and keeps it out of caches', async () => {
    const log = vi.spyOn(loggers.api, 'error').mockImplementation(() => {})
    mocks.findFile.mockRejectedValue(outage)
    const response = await send('/owner/file.txt?from=menu')
    expect(response.status).toBe(503)
    expect(response.headers.get('retry-after')).toBe('5')
    expect(response.headers.get('content-type')).toBe(
      'text/html; charset=utf-8'
    )
    expect(response.headers.get('cache-control')).toBe(DOCUMENT_CACHE_CONTROL)
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    const html = await response.text()
    expect(response.headers.get('content-length')).toBe(
      String(Buffer.byteLength(html, 'utf8'))
    )
    expect(html).toContain('Couldn’t load this page')
    expect(html).toContain('href="/owner/file.txt?from=menu"')
    expect(html).toContain('Try again')
    expect(html).toContain('href="/dashboard"')
    expect(html).toContain('<meta name="robots" content="noindex, nofollow">')
    // A page without the app bundle, which may be what failed to load.
    expect(html).not.toMatch(/<script[^>]*\ssrc=/)
    expect(log).toHaveBeenCalledWith(
      'Unhandled server error on GET /owner/file.txt',
      outage
    )
  })

  it('answers API and data paths with JSON', async () => {
    vi.spyOn(loggers.api, 'error').mockImplementation(() => {})
    mocks.findFirst.mockRejectedValue(outage)
    const response = await send('/_flare/data?path=%2Fsetup')
    expect(response.status).toBe(503)
    expect(response.headers.get('retry-after')).toBe('5')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toEqual({ error: 'Internal server error' })

    mocks.findFirst.mockRejectedValue(new Error('a bug'))
    const failed = await send('/_flare/data?path=%2Fsetup')
    expect(failed.status).toBe(500)
    expect(failed.headers.get('retry-after')).toBeNull()
  })
})

describe('HEAD answers', () => {
  it('declares the length of a short body and sends none', async () => {
    const head = await headResponse(
      new Response('<!doctype html><p>hi</p>', {
        status: 404,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })
    )
    expect(head.status).toBe(404)
    expect(head.body).toBeNull()
    expect(head.headers.get('content-length')).toBe('24')
    expect(head.headers.get('content-type')).toBe('text/html; charset=utf-8')
  })

  it('keeps a declared length and stops the stream behind it', async () => {
    const cancel = vi.fn()
    const body = new ReadableStream({ pull() {}, cancel })
    const head = await headResponse(
      new Response(body, { headers: { 'Content-Length': '1048576' } })
    )
    expect(head.headers.get('content-length')).toBe('1048576')
    expect(head.headers.get('transfer-encoding')).toBeNull()
    expect(cancel).toHaveBeenCalled()
  })

  it('reports a long or slow body as a stream, as GET sends it', async () => {
    const long = await headResponse(new Response(new Uint8Array(70 * 1024)))
    expect(long.headers.get('transfer-encoding')).toBe('chunked')
    expect(long.headers.get('content-length')).toBeNull()

    vi.useFakeTimers()
    const cancel = vi.fn()
    const pending = headResponse(
      new Response(new ReadableStream({ pull() {}, cancel }))
    )
    await vi.advanceTimersByTimeAsync(1000)
    const slow = await pending
    expect(slow.headers.get('transfer-encoding')).toBe('chunked')
    expect(cancel).toHaveBeenCalled()
  })

  it('passes a bodiless answer through', async () => {
    const redirect = new Response(null, {
      status: 302,
      headers: { Location: '/dashboard' },
    })
    expect(await headResponse(redirect)).toBe(redirect)
  })

  it('answers HEAD on a page with the length GET sends', async () => {
    const get = await send('/api/no-such-route')
    const head = await send('/api/no-such-route', { method: 'HEAD' })
    expect(get.status).toBe(404)
    expect(head.status).toBe(get.status)
    expect(head.headers.get('content-length')).toBe(
      String(Buffer.byteLength(await get.text(), 'utf8'))
    )
    expect(await head.text()).toBe('')
  })
})
