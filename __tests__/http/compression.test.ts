import { gunzipSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'

import {
  MAX_COMPRESSED_BYTES,
  MIN_COMPRESSED_BYTES,
  acceptsGzip,
  compressResponse,
} from '@/lib/http/compression'

const page = `<!doctype html><title>Shared file</title>${'<p>Flare share page</p>'.repeat(200)}`

const get = (headers: Record<string, string> = {}, method = 'GET') =>
  new Request('http://localhost/owner/file.png', { method, headers })
const gzipRequest = (method = 'GET') =>
  get({ 'Accept-Encoding': 'gzip, deflate, br, zstd' }, method)

function html(body = page, headers: Record<string, string> = {}, status = 200) {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', ...headers },
  })
}

describe('Accept-Encoding', () => {
  it('takes gzip only when the client allows it', () => {
    const cases: Array<[string | null, boolean]> = [
      ['gzip, deflate, br, zstd', true],
      ['gzip, br', true],
      ['GZIP', true],
      ['gzip;q=0.5', true],
      ['gzip; q=1.0, identity; q=0.5', true],
      ['*', true],
      ['br;q=1, *;q=0.1', true],
      ['identity;q=0, gzip', true],
      ['gzip, identity', true],
      [null, false],
      ['', false],
      ['identity', false],
      ['br', false],
      ['deflate', false],
      ['gzip;q=0', false],
      ['gzip;q=0.000, br', false],
      ['gzip;q=0, *', false],
      ['*;q=0', false],
      ['*;q=0, identity', false],
      ['gzip;q=0.5, identity', false],
      ['gzip;q=abc', false],
    ]
    for (const [header, expected] of cases)
      expect(acceptsGzip(header), String(header)).toBe(expected)
  })
})

describe('compressing an answer', () => {
  it('gzips a page with its new length and keeps every other header', async () => {
    const original = html(
      page,
      { Vary: 'User-Agent', 'X-Frame-Options': 'DENY' },
      404
    )
    original.headers.append('Set-Cookie', 'a=1; Path=/')
    original.headers.append('Set-Cookie', 'b=2; Path=/')
    const response = await compressResponse(gzipRequest(), original)

    expect(response.status).toBe(404)
    expect(response.headers.get('content-encoding')).toBe('gzip')
    expect(response.headers.get('vary')).toBe('User-Agent, Accept-Encoding')
    expect(response.headers.get('x-frame-options')).toBe('DENY')
    expect(response.headers.getSetCookie()).toEqual([
      'a=1; Path=/',
      'b=2; Path=/',
    ])
    const body = Buffer.from(await response.arrayBuffer())
    expect(response.headers.get('content-length')).toBe(String(body.length))
    expect(body.length).toBeLessThan(page.length / 4)
    expect(gunzipSync(body).toString('utf8')).toBe(page)
  })

  it('gzips JSON answers', async () => {
    const data = Array.from({ length: 80 }, (_, i) => ({ id: `file-${i}` }))
    const response = await compressResponse(
      gzipRequest(),
      Response.json({ data, success: true })
    )
    expect(response.headers.get('content-encoding')).toBe('gzip')
    expect(response.headers.get('vary')).toBe('Accept-Encoding')
    const body = Buffer.from(await response.arrayBuffer())
    expect(JSON.parse(gunzipSync(body).toString('utf8'))).toEqual({
      data,
      success: true,
    })
  })

  it('compresses a long body off the main thread', async () => {
    const long = page.repeat(40)
    expect(long.length).toBeGreaterThan(64 * 1024)
    const response = await compressResponse(gzipRequest(), html(long))
    const body = Buffer.from(await response.arrayBuffer())
    expect(response.headers.get('content-length')).toBe(String(body.length))
    expect(gunzipSync(body).toString('utf8')).toBe(long)
  })

  it('sends the body as it is, saying it varies, when gzip is not wanted', async () => {
    for (const request of [
      get(),
      get({ 'Accept-Encoding': 'identity' }),
      get({ 'Accept-Encoding': 'gzip;q=0, br' }),
      gzipRequest('HEAD'),
    ]) {
      const original = html(page, { 'Content-Length': String(page.length) })
      const response = await compressResponse(request, original)
      const label = `${request.method} ${request.headers.get('accept-encoding')}`
      expect(response.headers.get('content-encoding'), label).toBeNull()
      expect(response.headers.get('content-length'), label).toBe(
        String(page.length)
      )
      expect(response.headers.get('vary'), label).toBe('Accept-Encoding')
      expect(await response.text(), label).toBe(page)
    }
  })

  it('sends a body under the threshold as it is', async () => {
    const short = 'x'.repeat(MIN_COMPRESSED_BYTES - 1)
    for (const original of [
      html(short),
      html(short, { 'Content-Length': String(short.length) }),
      Response.json({ error: 'Unauthorized' }, { status: 401 }),
    ]) {
      const response = await compressResponse(gzipRequest(), original)
      expect(response.headers.get('content-encoding')).toBeNull()
      expect(response.headers.get('vary')).toBe('Accept-Encoding')
    }
    const atThreshold = await compressResponse(
      gzipRequest(),
      html('x'.repeat(MIN_COMPRESSED_BYTES))
    )
    expect(atThreshold.headers.get('content-encoding')).toBe('gzip')
  })

  it('sends a body over the limit as it is, such as a large archive listing', async () => {
    const entries = (bytes: number) =>
      `{"data":{"entries":["${'a'.repeat(bytes - 40)}"]},"success":true}`
    const over = entries(MAX_COMPRESSED_BYTES + 1)
    for (const original of [
      // An archive listing is a Blob of JSON parts, with no length header.
      new Response(new Blob([over], { type: 'application/json' })),
      html(over, { 'Content-Length': String(over.length) }),
    ]) {
      const response = await compressResponse(gzipRequest(), original)
      expect(response.headers.get('content-encoding')).toBeNull()
      expect(response.headers.get('vary')).toBe('Accept-Encoding')
      expect(await response.text()).toBe(over)
    }

    const atLimit = entries(MAX_COMPRESSED_BYTES)
    expect(atLimit.length).toBe(MAX_COMPRESSED_BYTES)
    const response = await compressResponse(
      gzipRequest(),
      new Response(new Blob([atLimit], { type: 'application/json' }))
    )
    expect(response.headers.get('content-encoding')).toBe('gzip')
    const body = Buffer.from(await response.arrayBuffer())
    expect(gunzipSync(body).toString('utf8')).toBe(atLimit)
  })

  it('never touches file bytes, ranges, encoded or no-transform answers', async () => {
    const untouched: Array<[string, Response]> = [
      [
        'inline file',
        html(page, { 'Content-Disposition': 'inline; filename="a.html"' }),
      ],
      [
        'download',
        Response.json(
          { a: page },
          {
            headers: { 'Content-Disposition': 'attachment; filename="a.json"' },
          }
        ),
      ],
      ['ranged file', html(page, { 'Accept-Ranges': 'bytes' })],
      [
        'range',
        html(
          page.slice(0, 2000),
          { 'Content-Range': `bytes 0-1999/${page.length}` },
          206
        ),
      ],
      ['already encoded', html(page, { 'Content-Encoding': 'br' })],
      [
        'no-transform',
        html(page, { 'Cache-Control': 'private, no-transform' }),
      ],
      [
        'event stream',
        new Response(page, {
          headers: { 'Content-Type': 'text/event-stream' },
        }),
      ],
      [
        'plain text',
        new Response(page, {
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        }),
      ],
      [
        'SVG',
        new Response(page, { headers: { 'Content-Type': 'image/svg+xml' } }),
      ],
    ]
    for (const [label, original] of untouched) {
      const before = [...original.headers]
      const response = await compressResponse(gzipRequest(), original)
      expect(response, label).toBe(original)
      expect([...response.headers], label).toEqual(before)
    }
  })

  it('leaves a stream marked no-transform unread', async () => {
    const pull = vi.fn()
    const stream = new ReadableStream({ pull }, { highWaterMark: 0 })
    const original = new Response(stream, {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store, no-transform',
      },
    })
    const response = await compressResponse(gzipRequest(), original)
    expect(response).toBe(original)
    expect(response.bodyUsed).toBe(false)
    expect(pull).not.toHaveBeenCalled()
  })

  it('copies an answer whose headers are read-only, such as a fetched one', async () => {
    const fetched = await fetch(`data:text/html,${encodeURIComponent(page)}`)
    const response = await compressResponse(get(), fetched)
    expect(response.headers.get('vary')).toBe('Accept-Encoding')
    expect(response.headers.get('content-encoding')).toBeNull()
    expect(await response.text()).toBe(page)
  })

  it('keeps a Vary that already names Accept-Encoding or *', async () => {
    for (const vary of ['accept-encoding', 'Cookie, Accept-Encoding', '*']) {
      const response = await compressResponse(get(), html(page, { Vary: vary }))
      expect(response.headers.get('vary')).toBe(vary)
    }
  })
})
