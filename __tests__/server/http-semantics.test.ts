import { createApp } from '@/server/app'
import { Prisma } from '@prisma/client'
import { gunzipSync } from 'node:zlib'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest'

import { configureAuditWriter } from '@/lib/audit'
import { DEFAULT_APPEARANCE } from '@/lib/customization/defaults'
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

const shellConfig = {
  settings: {
    appearance: { theme: 'system' },
    customization: { published: DEFAULT_APPEARANCE },
    general: {
      credits: { showFooter: true },
      mcp: { enabled: false },
      storage: {
        maxUploadSize: { value: 100, unit: 'MB', unlimited: false },
        quotas: { enabled: false, default: { value: 1, unit: 'GB' } },
      },
    },
  },
}

vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    user: { findFirst: mocks.findFirst, findUnique: async () => null },
    file: { findFirst: mocks.findFile, findUnique: mocks.findFile },
    vaultFolder: { findUnique: async () => null },
  },
}))
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  authOptions: {},
  getAuthOptions: async () => ({}),
  getAccessSession: async () => null,
}))
vi.mock('@/lib/auth/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/server')>()),
  getServerSession: mocks.session,
  getRequestSession: mocks.session,
}))
vi.mock('@/lib/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/config')>()),
  getConfig: async () => shellConfig,
  getConfigOrDefaults: async () => shellConfig,
}))
vi.mock('@/lib/customization/recovery', () => ({
  isAppearanceRecovery: async () => false,
}))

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
  vi.useRealTimers()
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
    expect(response.status).toBe(500)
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

  it('keeps the secret of a transfer URL out of the log', async () => {
    const log = vi.spyOn(loggers.api, 'error').mockImplementation(() => {})
    const settings = vi.spyOn(shellConfig.settings.general, 'mcp', 'get')
    onTestFinished(() => settings.mockRestore())
    settings.mockImplementation(() => {
      throw outage
    })
    for (const [method, path, logged] of [
      ['GET', '/SECRET', '/...'],
      ['POST', '/SECRET/parts', '/.../parts'],
      ['PUT', '/SECRET/parts/upload/1', '/.../parts/upload/1'],
      ['GET', '/SECRET/files/photo', '/.../files/photo'],
    ]) {
      log.mockClear()
      const response = await send(`/api/mcp/transfer${path}`, {
        method,
        ...(method !== 'GET' && { body: 'x' }),
      })
      expect(response.status).toBe(500)
      expect(log).toHaveBeenCalledExactlyOnceWith(
        `Unhandled server error on ${method} /api/mcp/transfer${logged}`,
        outage
      )
      expect(await response.text()).not.toContain('SECRET')
    }
  })

  it('answers API and data paths with JSON', async () => {
    vi.spyOn(loggers.api, 'error').mockImplementation(() => {})
    mocks.findFirst.mockRejectedValue(outage)
    const response = await send('/_flare/data?path=%2Fsetup')
    expect(response.status).toBe(500)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toEqual({ error: 'Internal server error' })
  })
})

describe('compressed answers', () => {
  const gzip = { 'Accept-Encoding': 'gzip, deflate, br, zstd' }

  it('gzips a page for a client that accepts it, with its real length', async () => {
    const plain = await send('/owner/missing.png')
    const html = await plain.text()
    expect(plain.headers.get('content-encoding')).toBeNull()
    expect(plain.headers.get('vary')).toBe('Accept-Encoding')

    const response = await send('/owner/missing.png', { headers: gzip })
    expect(response.status).toBe(404)
    expect(response.headers.get('content-encoding')).toBe('gzip')
    expect(response.headers.get('vary')).toBe('Accept-Encoding')
    expect(response.headers.get('cache-control')).toBe(DOCUMENT_CACHE_CONTROL)
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    const body = Buffer.from(await response.arrayBuffer())
    expect(response.headers.get('content-length')).toBe(String(body.length))
    expect(body.length).toBeLessThan(Buffer.byteLength(html) / 2)
    expect(gunzipSync(body).toString('utf8')).toBe(html)
  })

  it('answers HEAD with the uncompressed length, as Flare 3.2 did', async () => {
    const plain = await send('/owner/missing.png')
    const head = await send('/owner/missing.png', {
      method: 'HEAD',
      headers: gzip,
    })
    expect(head.headers.get('content-encoding')).toBeNull()
    expect(head.headers.get('vary')).toBe('Accept-Encoding')
    expect(head.headers.get('content-length')).toBe(
      String(Buffer.byteLength(await plain.text()))
    )
    expect(await head.text()).toBe('')
  })

  it('gzips JSON answers', async () => {
    mocks.findFile.mockResolvedValue({
      id: 'file-1',
      name: 'scan.png',
      urlPath: '/owner/scan.png',
      path: 'scan.png',
      mimeType: 'image/png',
      userId: 'owner',
      visibility: 'PUBLIC',
      password: null,
      isOcrProcessed: true,
      ocrText: 'Text Flare read from this image. '.repeat(100),
      ocrConfidence: 0.9,
      ocrTagsPendingAt: null,
    })
    const plain = await send('/api/files/file-1/ocr')
    const json = await plain.text()
    expect(plain.status).toBe(200)
    expect(plain.headers.get('content-encoding')).toBeNull()
    const response = await send('/api/files/file-1/ocr', { headers: gzip })
    expect(response.headers.get('content-encoding')).toBe('gzip')
    expect(response.headers.get('vary')).toContain('Accept-Encoding')
    const body = Buffer.from(await response.arrayBuffer())
    expect(response.headers.get('content-length')).toBe(String(body.length))
    expect(gunzipSync(body).toString('utf8')).toBe(json)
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
