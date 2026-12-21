import { afterEach, describe, expect, it, vi } from 'vitest'

import { HttpError } from '@/lib/http/errors'
import { assertBrowserWrite, readForm, readJson } from '@/lib/http/request'
import { publicOrigin as configuredOrigin } from '@/lib/security/public-origin'
import { isSameOriginRequest } from '@/lib/security/request-origin'

const publicOrigin = 'https://preview-flare.up.railway.app'
const internalUrl = 'http://preview-app.railway.internal:3000/api/customization'
const request = (headers: Record<string, string> = {}) =>
  new Request(internalUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: '{}',
  })

/** The refusal's status, or null when the request may proceed. */
function refusal(check: () => void) {
  try {
    check()
    return null
  } catch (error) {
    return (error as HttpError).status
  }
}

afterEach(() => vi.unstubAllEnvs())

describe('proxied browser request origins', () => {
  it('accepts the configured public HTTPS origin through an internal HTTP hop', () => {
    vi.stubEnv('NEXTAUTH_URL', publicOrigin)
    const proxied = request({
      Origin: publicOrigin,
      'Sec-Fetch-Site': 'same-origin',
    })
    expect(isSameOriginRequest(proxied)).toBe(true)
    expect(refusal(() => assertBrowserWrite(proxied))).toBeNull()
  })

  it('normalizes the configured origin without trusting an arbitrary path in Origin', () => {
    vi.stubEnv('NEXTAUTH_URL', publicOrigin + '/api/auth')
    expect(isSameOriginRequest(request({ Origin: publicOrigin }))).toBe(true)
    expect(
      isSameOriginRequest(request({ Origin: publicOrigin + '/api/auth' }))
    ).toBe(false)
  })

  it('keeps direct and non-browser requests working', () => {
    vi.stubEnv('NEXTAUTH_URL', publicOrigin)
    vi.stubEnv('PORT', '3000')
    // Opened on the machine itself, at the port Flare listens on.
    expect(
      isSameOriginRequest(request({ Origin: 'http://localhost:3000' }))
    ).toBe(true)
    expect(isSameOriginRequest(request())).toBe(true)
  })

  it("never takes Flare's origin from the request's URL or Host", () => {
    vi.stubEnv('NEXTAUTH_URL', publicOrigin)
    vi.stubEnv('PORT', '3000')
    expect(
      isSameOriginRequest(request({ Origin: new URL(internalUrl).origin }))
    ).toBe(false)
    expect(
      isSameOriginRequest(
        new Request('http://attacker.example/api/tags', {
          method: 'POST',
          headers: {
            Origin: 'http://attacker.example',
            Host: 'attacker.example',
          },
        })
      )
    ).toBe(false)
  })

  it.each([
    'https://attacker.example',
    'https://preview-flare.up.railway.app.attacker.example',
    'http://preview-flare.up.railway.app',
    publicOrigin + ':8443',
    'null',
  ])('rejects an unrelated origin: %s', (origin) => {
    vi.stubEnv('NEXTAUTH_URL', publicOrigin)
    expect(refusal(() => assertBrowserWrite(request({ Origin: origin })))).toBe(
      403
    )
  })

  it('does not trust spoofed proxy headers', () => {
    vi.stubEnv('NEXTAUTH_URL', publicOrigin)
    expect(
      isSameOriginRequest(
        request({
          Origin: 'https://attacker.example',
          Host: 'attacker.example',
          'X-Forwarded-Host': 'attacker.example',
          'X-Forwarded-Proto': 'https',
          Forwarded: 'host=attacker.example;proto=https',
        })
      )
    ).toBe(false)
  })

  it.each([publicOrigin, undefined])(
    'rejects cross-site fetches even with a permitted or absent origin: %s',
    (origin) => {
      vi.stubEnv('NEXTAUTH_URL', publicOrigin)
      expect(
        isSameOriginRequest(
          request({
            ...(origin ? { Origin: origin } : {}),
            'Sec-Fetch-Site': 'cross-site',
          })
        )
      ).toBe(false)
    }
  )

  it.each([
    '',
    'not a URL',
    'file:///tmp/flare',
    'https://user:secret@preview-flare.up.railway.app',
  ])('fails closed for an invalid configured public URL: %s', (configured) => {
    vi.stubEnv('NEXTAUTH_URL', configured)
    vi.stubEnv('PORT', '3000')
    expect(isSameOriginRequest(request({ Origin: publicOrigin }))).toBe(false)
    expect(
      isSameOriginRequest(request({ Origin: 'http://localhost:3000' }))
    ).toBe(true)
  })

  it('checks writes only: reads from other origins are not refused', () => {
    vi.stubEnv('NEXTAUTH_URL', publicOrigin)
    for (const method of ['GET', 'HEAD', 'OPTIONS'])
      expect(
        refusal(() =>
          assertBrowserWrite(
            new Request(internalUrl, {
              method,
              headers: { Origin: 'https://attacker.example' },
            })
          )
        )
      ).toBeNull()
  })

  it('makes a browser write send JSON or a multipart form, as its reader expects', async () => {
    vi.stubEnv('NEXTAUTH_URL', publicOrigin)
    const write = (contentType: string, body: BodyInit = '{}') => {
      const write = new Request(internalUrl, {
        method: 'POST',
        headers: { Origin: publicOrigin, 'Content-Type': contentType },
        body,
      })
      assertBrowserWrite(write)
      return write
    }
    for (const type of [
      'text/plain',
      'application/x-www-form-urlencoded',
      'multipart/form-data; boundary=fixture',
    ])
      await expect(readJson(write(type))).rejects.toMatchObject({
        status: 415,
        message: 'Use application/json.',
      })
    expect(await readJson(write('application/json; charset=utf-8'))).toEqual({})
    await expect(
      readForm(write('application/x-www-form-urlencoded', 'a=b'), {
        limit: 1024,
      })
    ).rejects.toMatchObject({
      status: 415,
      message: 'Use multipart/form-data.',
    })
    const form = new FormData()
    form.set('name', 'value')
    const upload = new Request(internalUrl, {
      method: 'POST',
      headers: { Origin: publicOrigin },
      body: form,
    })
    assertBrowserWrite(upload)
    expect((await readForm(upload, { limit: 1024 })).get('name')).toBe('value')
  })

  it('leaves the body type of requests no session authenticated to the route', async () => {
    const tokenRequest = new Request(internalUrl, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer flr_token',
        'Content-Type': 'text/plain',
      },
      body: '{"url":"https://example.com"}',
    })
    expect(await readJson(tokenRequest)).toEqual({ url: 'https://example.com' })
  })
})

// Cookie-authenticated writes in the red-team matrix, with Flare on port
// 3000 and NEXTAUTH_URL http://localhost:3000. Next.js decided each of them
// this way; requests reach Flare as http://<Host>/... as they do under Bun.
describe('origins of direct requests, as Next.js judged them', () => {
  const own = 'localhost:3000'
  const write = (headers: Record<string, string>) =>
    new Request(`http://${headers.Host}/api/tags`, {
      method: 'POST',
      headers,
    })

  it.each<[string, Record<string, string>, boolean]>([
    ['default', { Host: own, Origin: `http://${own}` }, true],
    [
      'TLS proxy',
      { Host: own, 'X-Forwarded-Proto': 'https', Origin: `https://${own}` },
      true,
    ],
    [
      'TLS proxy, public origin',
      { Host: own, 'X-Forwarded-Proto': 'https', Origin: `http://${own}` },
      true,
    ],
    [
      'proto list',
      {
        Host: own,
        'X-Forwarded-Proto': 'https, http',
        Origin: `https://${own}`,
      },
      true,
    ],
    [
      'explicit http',
      { Host: own, 'X-Forwarded-Proto': 'http', Origin: `http://${own}` },
      true,
    ],
    ['no Origin', { Host: own }, true],
    [
      'foreign Host',
      { Host: 'files.example.com', Origin: 'http://files.example.com' },
      false,
    ],
    [
      'foreign Host over TLS',
      {
        Host: 'files.example.com',
        'X-Forwarded-Proto': 'https',
        Origin: 'https://files.example.com',
      },
      false,
    ],
    [
      'loopback IP Host',
      { Host: '127.0.0.1:3000', Origin: 'http://127.0.0.1:3000' },
      false,
    ],
    [
      'loopback IP Origin',
      { Host: own, Origin: 'http://127.0.0.1:3000' },
      false,
    ],
    [
      'loopback IP over TLS',
      {
        Host: '127.0.0.1:3000',
        'X-Forwarded-Proto': 'https',
        Origin: 'https://127.0.0.1:3000',
      },
      false,
    ],
    [
      'X-Forwarded-Host',
      {
        Host: own,
        'X-Forwarded-Host': 'evil.example',
        Origin: 'http://evil.example',
      },
      false,
    ],
    [
      'proto in capitals',
      { Host: own, 'X-Forwarded-Proto': 'HTTPS', Origin: `https://${own}` },
      false,
    ],
    ['https without a proxy', { Host: own, Origin: `https://${own}` }, false],
    ['null Origin', { Host: own, Origin: 'null' }, false],
    [
      'unspecified address',
      { Host: own, Origin: 'http://0.0.0.0:3000' },
      false,
    ],
    ['no port', { Host: 'localhost', Origin: 'http://localhost' }, false],
    [
      'forwarded port',
      {
        Host: own,
        'X-Forwarded-Proto': 'https',
        'X-Forwarded-Port': '443',
        Origin: 'https://localhost',
      },
      false,
    ],
  ])('%s', (_case, headers, allowed) => {
    vi.stubEnv('NEXTAUTH_URL', 'http://localhost:3000')
    vi.stubEnv('PORT', '3000')
    expect(isSameOriginRequest(write(headers))).toBe(allowed)
  })

  it('takes the public origin whatever Host the proxy passes', () => {
    vi.stubEnv('NEXTAUTH_URL', 'https://files.example.test')
    vi.stubEnv('PORT', '3000')
    const tls = 'https://files.example.test'
    expect(
      isSameOriginRequest(write({ Host: 'files.example.test', Origin: tls }))
    ).toBe(true)
    expect(
      isSameOriginRequest(
        write({
          Host: 'files.example.test',
          Origin: 'http://files.example.test',
        })
      )
    ).toBe(false)
  })

  it('uses the address FLARE_LISTEN_HOST names, unless it is a loopback one', () => {
    vi.stubEnv('NEXTAUTH_URL', 'https://files.example.test')
    vi.stubEnv('PORT', '3000')
    vi.stubEnv('FLARE_LISTEN_HOST', '10.0.0.5')
    expect(
      isSameOriginRequest(
        write({ Host: 'evil.example', Origin: 'http://10.0.0.5:3000' })
      )
    ).toBe(true)
    vi.stubEnv('FLARE_LISTEN_HOST', '127.0.0.1')
    expect(
      isSameOriginRequest(write({ Host: own, Origin: 'http://localhost:3000' }))
    ).toBe(true)
    expect(
      isSameOriginRequest(write({ Host: own, Origin: 'http://127.0.0.1:3000' }))
    ).toBe(false)
  })
})

describe('the public origin', () => {
  it.each([
    ['https://files.example.com', 'https://files.example.com'],
    ['https://files.example.com/base/', 'https://files.example.com'],
    ['http://localhost:3000', 'http://localhost:3000'],
  ])('reads %s as an http(s) URL', (configured, origin) => {
    expect(configuredOrigin({ NEXTAUTH_URL: configured })?.origin).toBe(origin)
  })

  it.each([
    undefined,
    '',
    'files.example.com',
    'ftp://files.example.com',
    'https://user:secret@files.example.com',
  ])('has none when NEXTAUTH_URL is %s', (configured) => {
    expect(configuredOrigin({ NEXTAUTH_URL: configured })).toBeNull()
  })
})
