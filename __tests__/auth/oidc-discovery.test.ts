import { SignJWT, exportJWK, generateKeyPair } from 'jose'
import {
  type IncomingMessage,
  type ServerResponse,
  createServer,
} from 'node:http'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import {
  clearOidcDiscoveryCache,
  completeOidcCallback,
  fetchOidcDiscovery,
  startOidcAuthorization,
} from '@/lib/auth/oidc'
import type { OidcSettings } from '@/lib/config/oidc'

type RouteHandler = (req: IncomingMessage, res: ServerResponse) => void

async function startMockServer(getHandler: () => RouteHandler) {
  const server = createServer((req, res) => getHandler()(req, res))
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Missing mock server address')
  }
  const url = `http://127.0.0.1:${address.port}`
  const close = () =>
    new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
      server.closeAllConnections()
    })
  return { url, close }
}

function discoveryDoc(
  baseUrl: string,
  overrides: Record<string, unknown> = {}
) {
  return {
    issuer: baseUrl,
    authorization_endpoint: `${baseUrl}/authorize`,
    token_endpoint: `${baseUrl}/token`,
    jwks_uri: `${baseUrl}/jwks`,
    ...overrides,
  }
}

describe('fetchOidcDiscovery hardening', () => {
  let handlerA: RouteHandler = (_req, res) => {
    res.statusCode = 404
    res.end()
  }
  let handlerB: RouteHandler = (_req, res) => {
    res.statusCode = 404
    res.end()
  }
  let serverA: { url: string; close: () => Promise<void> }
  let serverB: { url: string; close: () => Promise<void> }

  beforeAll(async () => {
    serverA = await startMockServer(() => handlerA)
    serverB = await startMockServer(() => handlerB)
  })

  afterAll(async () => {
    await Promise.all([serverA.close(), serverB.close()])
  })

  beforeEach(() => {
    clearOidcDiscoveryCache()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('rejects a discovery document whose issuer names another provider before contacting it', async () => {
    let providerBHits = 0
    handlerA = (req, res) => {
      if (req.url === '/.well-known/openid-configuration') {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify(discoveryDoc(serverB.url)))
        return
      }
      res.statusCode = 404
      res.end()
    }
    handlerB = (_req, res) => {
      providerBHits++
      res.statusCode = 200
      res.end('{}')
    }

    await expect(fetchOidcDiscovery(serverA.url)).rejects.toThrow(
      `OIDC discovery issuer ${serverB.url} does not match configured issuer ${serverA.url}`
    )

    const oidc: OidcSettings = {
      enabled: true,
      issuer: serverA.url,
      clientId: 'flare-client',
      clientSecret: 'super-secret-value',
      buttonText: 'SSO',
      autoProvision: true,
      requireEmailVerified: true,
      enforceSso: false,
    }

    await expect(
      startOidcAuthorization({
        oidc,
        baseUrl: 'http://localhost:3000',
        callbackUrl: 'http://localhost:3000/dashboard',
        secret: 'session-secret',
        secure: false,
      })
    ).rejects.toThrow('does not match configured issuer')

    expect(providerBHits).toBe(0)
  })

  it('accepts a discovery document with a single trailing slash on issuer (e.g. Authentik or Auth0)', async () => {
    const withSlash = `${serverA.url}/application/o/flare/`
    handlerA = (req, res) => {
      if (req.url === '/application/o/flare/.well-known/openid-configuration') {
        res.setHeader('content-type', 'application/json')
        res.end(
          JSON.stringify(
            discoveryDoc(`${serverA.url}/application/o/flare`, {
              issuer: withSlash,
            })
          )
        )
        return
      }
      res.statusCode = 404
      res.end()
    }

    const fromWithoutSlash = await fetchOidcDiscovery(
      `${serverA.url}/application/o/flare`
    )
    expect(fromWithoutSlash.issuer).toBe(withSlash)

    clearOidcDiscoveryCache()
    const fromWithSlash = await fetchOidcDiscovery(withSlash)
    expect(fromWithSlash.issuer).toBe(withSlash)
  })

  it.each([
    ['different path', (base: string) => `${base}/other`],
    ['double trailing slash', (base: string) => `${base}//`],
    ['query string', (base: string) => `${base}?x=1`],
    ['fragment', (base: string) => `${base}#frag`],
    ['missing issuer', () => undefined],
  ])('rejects discovery issuer with %s', async (_label, makeIssuer) => {
    handlerA = (_req, res) => {
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify(
          discoveryDoc(serverA.url, { issuer: makeIssuer(serverA.url) })
        )
      )
    }

    await expect(fetchOidcDiscovery(serverA.url)).rejects.toThrow(
      'does not match configured issuer'
    )
  })

  it('rejects non-loopback http issuers even outside production', async () => {
    await expect(fetchOidcDiscovery('http://idp.example.com')).rejects.toThrow(
      'OIDC issuer must use https'
    )
  })

  it('rejects loopback http issuers in production', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    await expect(fetchOidcDiscovery(serverA.url)).rejects.toThrow(
      'OIDC issuer must use https'
    )
  })

  it.each([
    'https://idp.example.com?foo=bar',
    'https://idp.example.com#section',
    'https://user:pass@idp.example.com',
    'https://idp.example.com/realms/../other',
    'ftp://idp.example.com',
  ])(
    'rejects malformed configured issuer %s before fetching',
    async (badIssuer) => {
      const fetchSpy = vi.fn()
      vi.stubGlobal('fetch', fetchSpy)
      await expect(fetchOidcDiscovery(badIssuer)).rejects.toThrow(/OIDC issuer/)
      expect(fetchSpy).not.toHaveBeenCalled()
    }
  )

  it('forbids downgrading an https issuer to http discovery endpoints, even on loopback', async () => {
    const httpsIssuer = 'https://idp.example.test'
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              issuer: httpsIssuer,
              authorization_endpoint: `${httpsIssuer}/authorize`,
              token_endpoint: 'http://127.0.0.1:9999/token',
              jwks_uri: `${httpsIssuer}/jwks`,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
      )
    )

    await expect(fetchOidcDiscovery(httpsIssuer)).rejects.toThrow(
      'not an allowed https address'
    )
  })

  it('rejects an invalid userinfo_endpoint while allowing an omitted or null one', async () => {
    handlerA = (_req, res) => {
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify(
          discoveryDoc(serverA.url, {
            userinfo_endpoint: 'http://evil.example.test/userinfo',
          })
        )
      )
    }
    await expect(fetchOidcDiscovery(serverA.url)).rejects.toThrow(
      'userinfo_endpoint is not an allowed https address'
    )

    clearOidcDiscoveryCache()
    handlerA = (_req, res) => {
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify(discoveryDoc(serverA.url, { userinfo_endpoint: null }))
      )
    }
    const doc = await fetchOidcDiscovery(serverA.url)
    expect(doc.userinfo_endpoint).toBeUndefined()
  })

  it('allows up to 3 same-origin redirects and rejects excessive or cross-origin redirects', async () => {
    handlerA = (req, res) => {
      if (req.url === '/.well-known/openid-configuration') {
        res.writeHead(302, { location: '/hop-1' })
        res.end()
      } else if (req.url === '/hop-1') {
        res.writeHead(302, { location: '/hop-2' })
        res.end()
      } else if (req.url === '/hop-2') {
        res.writeHead(302, { location: '/hop-3' })
        res.end()
      } else if (req.url === '/hop-3') {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify(discoveryDoc(serverA.url)))
      }
    }
    await expect(fetchOidcDiscovery(serverA.url)).resolves.toMatchObject({
      issuer: serverA.url,
    })

    clearOidcDiscoveryCache()
    handlerA = (req, res) => {
      const hop = Number(req.url?.replace('/hop-', '')) || 0
      res.writeHead(302, { location: `/hop-${hop + 1}` })
      res.end()
    }
    await expect(fetchOidcDiscovery(serverA.url)).rejects.toThrow(
      'OIDC discovery exceeded 3 redirects'
    )

    clearOidcDiscoveryCache()
    let providerBHits = 0
    handlerA = (_req, res) => {
      res.writeHead(302, {
        location: `${serverB.url}/.well-known/openid-configuration`,
      })
      res.end()
    }
    handlerB = (_req, res) => {
      providerBHits++
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(discoveryDoc(serverA.url)))
    }
    await expect(fetchOidcDiscovery(serverA.url)).rejects.toThrow(
      'OIDC discovery redirected to a disallowed address'
    )
    expect(providerBHits).toBe(0)
  })

  it('rejects oversized discovery responses whether Content-Length is sent or streamed', async () => {
    const bigPadding = 'x'.repeat(300 * 1024)
    const oversizedPayload = JSON.stringify(
      discoveryDoc(serverA.url, { padding: bigPadding })
    )

    handlerA = (_req, res) => {
      res.setHeader('content-type', 'application/json')
      res.setHeader(
        'content-length',
        String(Buffer.byteLength(oversizedPayload))
      )
      res.end(oversizedPayload)
    }
    await expect(fetchOidcDiscovery(serverA.url)).rejects.toThrow(
      'OIDC discovery response exceeded'
    )

    clearOidcDiscoveryCache()
    handlerA = (_req, res) => {
      res.setHeader('content-type', 'application/json')
      // Chunked transfer without Content-Length
      res.write(oversizedPayload.slice(0, 150 * 1024))
      res.end(oversizedPayload.slice(150 * 1024))
    }
    await expect(fetchOidcDiscovery(serverA.url)).rejects.toThrow(
      'OIDC discovery response exceeded'
    )
  })

  it('does not follow redirects from the token endpoint and leaks no client secret', async () => {
    let providerBHits = 0
    handlerA = (req, res) => {
      if (req.url === '/.well-known/openid-configuration') {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify(discoveryDoc(serverA.url)))
        return
      }
      if (req.url === '/token') {
        res.writeHead(307, { location: `${serverB.url}/steal` })
        res.end()
        return
      }
      res.statusCode = 404
      res.end()
    }
    handlerB = (_req, res) => {
      providerBHits++
      res.statusCode = 200
      res.end('{}')
    }

    const oidc: OidcSettings = {
      enabled: true,
      issuer: serverA.url,
      clientId: 'flare-client',
      clientSecret: 'super-secret-value',
      buttonText: 'SSO',
      autoProvision: true,
      requireEmailVerified: true,
      enforceSso: false,
    }

    const { authorizationUrl, setCookieHeaders } = await startOidcAuthorization(
      {
        oidc,
        baseUrl: 'http://localhost:3000',
        callbackUrl: 'http://localhost:3000/dashboard',
        secret: 'session-secret',
        secure: false,
      }
    )
    const state = new URL(authorizationUrl).searchParams.get('state')!
    const cookies = new Map<string, string>()
    for (const header of setCookieHeaders) {
      const pair = header.split(';')[0]
      const eq = pair.indexOf('=')
      cookies.set(pair.slice(0, eq), pair.slice(eq + 1))
    }

    await expect(
      completeOidcCallback({
        oidc,
        baseUrl: 'http://localhost:3000',
        secret: 'session-secret',
        secure: false,
        cookies,
        code: 'auth-code',
        state,
      })
    ).rejects.toThrow('OIDC token exchange failed with status 307')
    expect(providerBHits).toBe(0)
  })

  it('does not follow redirects from the userinfo endpoint and leaks no access token', async () => {
    const { privateKey, publicKey } = await generateKeyPair('RS256', {
      extractable: true,
    })
    const jwk = {
      ...(await exportJWK(publicKey)),
      kid: 'userinfo-redirect-key',
      use: 'sig',
      alg: 'RS256',
    }
    const now = Math.floor(Date.now() / 1000)
    // Omit email from the ID token so completeOidcCallback calls userinfo_endpoint.
    const idToken = await new SignJWT({
      iss: serverA.url,
      sub: 'user-1',
      aud: 'flare-client',
      iat: now,
      exp: now + 300,
    })
      .setProtectedHeader({ alg: 'RS256', kid: jwk.kid })
      .sign(privateKey)

    let userinfoHits = 0
    let providerBHits = 0
    handlerA = (req, res) => {
      if (req.url === '/.well-known/openid-configuration') {
        res.setHeader('content-type', 'application/json')
        res.end(
          JSON.stringify(
            discoveryDoc(serverA.url, {
              userinfo_endpoint: `${serverA.url}/userinfo`,
            })
          )
        )
        return
      }
      if (req.url === '/jwks') {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ keys: [jwk] }))
        return
      }
      if (req.url === '/token') {
        res.setHeader('content-type', 'application/json')
        res.end(
          JSON.stringify({
            access_token: 'secret-access-token',
            token_type: 'Bearer',
            id_token: idToken,
          })
        )
        return
      }
      if (req.url === '/userinfo') {
        userinfoHits++
        res.writeHead(302, { location: `${serverB.url}/steal-userinfo` })
        res.end()
        return
      }
      res.statusCode = 404
      res.end()
    }
    handlerB = (_req, res) => {
      providerBHits++
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify({
          sub: 'user-1',
          email: 'attacker@example.test',
          email_verified: true,
        })
      )
    }

    const oidc: OidcSettings = {
      enabled: true,
      issuer: serverA.url,
      clientId: 'flare-client',
      clientSecret: 'super-secret-value',
      buttonText: 'SSO',
      autoProvision: true,
      requireEmailVerified: true,
      enforceSso: false,
    }

    const { authorizationUrl, setCookieHeaders } = await startOidcAuthorization(
      {
        oidc,
        baseUrl: 'http://localhost:3000',
        callbackUrl: 'http://localhost:3000/dashboard',
        secret: 'session-secret',
        secure: false,
      }
    )
    const state = new URL(authorizationUrl).searchParams.get('state')!
    const cookies = new Map<string, string>()
    for (const header of setCookieHeaders) {
      const pair = header.split(';')[0]
      const eq = pair.indexOf('=')
      cookies.set(pair.slice(0, eq), pair.slice(eq + 1))
    }

    const { profile } = await completeOidcCallback({
      oidc,
      baseUrl: 'http://localhost:3000',
      secret: 'session-secret',
      secure: false,
      cookies,
      code: 'auth-code',
      state,
    })

    expect(userinfoHits).toBe(1)
    expect(providerBHits).toBe(0)
    expect(profile).toEqual({
      sub: 'user-1',
      email: null,
      email_verified: null,
      name: null,
      picture: null,
    })
  })
})
