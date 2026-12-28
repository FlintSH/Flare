import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { credentialSignIns } from '@/lib/auth'
import { handleAuthRequest } from '@/lib/auth/handler'
import {
  authCookieNames,
  createCsrfToken,
  decodeJwt,
  encodeJwt,
} from '@/lib/auth/jwt'
import { getServerSession } from '@/lib/auth/server'
import { DEFAULT_CONFIG } from '@/lib/config'
import { DEFAULT_EMAIL_CONFIG } from '@/lib/email/schema'
import { withRequestContext } from '@/lib/runtime/request-scope'

const SECRET = 'handler-and-client-test-secret-32-chars!!'
const APP = 'http://localhost:3000'

const db = vi.hoisted(() => ({
  user: {
    findUnique: vi.fn(),
    updateMany: vi.fn(),
  },
  role: { findUnique: vi.fn() },
  browserSession: {
    create: vi.fn(),
    findFirst: vi.fn(),
    updateMany: vi.fn(),
  },
  loginAttempt: { create: vi.fn() },
  $queryRaw: vi.fn(),
  $transaction: vi.fn(),
}))

const mocks = vi.hoisted(() => ({
  config: vi.fn(),
  recordAudit: vi.fn(),
}))

vi.mock('@/lib/database/prisma', () => ({ prisma: db }))
vi.mock('@/lib/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/config')>()),
  getConfig: mocks.config,
}))
vi.mock('@/lib/email/config', () => ({
  getEmailConfig: async () => structuredClone(DEFAULT_EMAIL_CONFIG),
}))
vi.mock('@/lib/audit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit')>()),
  recordAudit: mocks.recordAudit,
}))

const userRow = {
  id: 'u-1',
  name: 'Alex',
  email: 'alex@example.test',
  image: null,
  sessionVersion: 2,
  passkeyRequired: false,
  emailVerified: null,
  emailVerifiedFor: null,
  emailVerificationSource: null,
  emailExempt: false,
  createdAt: new Date('2025-01-01T00:00:00.000Z'),
  storageUsed: 0,
  urlId: 'alex1',
  vanityId: null,
  randomizeFileUrls: false,
  roles: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('NEXTAUTH_URL', APP)
  vi.stubEnv('NEXTAUTH_SECRET', SECRET)

  mocks.config.mockImplementation(async () => structuredClone(DEFAULT_CONFIG))
  db.user.findUnique.mockResolvedValue({ ...userRow })
  db.role.findUnique.mockResolvedValue({
    id: 'everyone',
    name: 'Everyone',
    description: '',
    color: '#64748b',
    position: 0,
    systemKey: 'everyone',
    permissions: ['files.read', 'files.upload'],
  })
  db.browserSession.findFirst.mockResolvedValue({
    id: 'sess-1',
    userId: 'u-1',
    sessionVersion: 2,
    revokedAt: null,
    expiresAt: new Date(Date.now() + 3_600_000),
    lastSeenAt: new Date(),
  })
  db.browserSession.updateMany.mockResolvedValue({ count: 1 })
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('auth protocol handler (/api/auth/*)', () => {
  it('issues and reuses signed CSRF cookies', async () => {
    const first = await handleAuthRequest(new Request(`${APP}/api/auth/csrf`))
    expect(first.status).toBe(200)
    expect(first.headers.get('cache-control')).toBe('no-store')
    const { csrfToken } = (await first.json()) as { csrfToken: string }
    expect(csrfToken).toMatch(/^[0-9a-f]{64}$/)
    const setCookie = first.headers.getSetCookie()[0]
    expect(setCookie).toContain('next-auth.csrf-token=')

    const cookiePair = setCookie.split(';')[0]
    const second = await handleAuthRequest(
      new Request(`${APP}/api/auth/csrf`, {
        headers: { cookie: cookiePair },
      })
    )
    expect(await second.json()).toEqual({ csrfToken })
    expect(second.headers.getSetCookie()).toEqual([])
  })

  it('lists built-in providers and conditionally includes OIDC', async () => {
    const withoutOidc = await handleAuthRequest(
      new Request(`${APP}/api/auth/providers`)
    )
    const baseProviders = (await withoutOidc.json()) as Record<string, unknown>
    expect(Object.keys(baseProviders)).toEqual([
      'credentials',
      'passkey',
      'passkey-recovery',
    ])

    mocks.config.mockImplementation(async () => {
      const cfg = structuredClone(DEFAULT_CONFIG)
      cfg.settings.general.oidc = {
        ...cfg.settings.general.oidc,
        enabled: true,
        issuer: 'https://idp.example.test',
        clientId: 'client-id',
        clientSecret: 'client-secret',
      }
      return cfg
    })
    const withOidc = await handleAuthRequest(
      new Request(`${APP}/api/auth/providers`)
    )
    expect(
      Object.keys((await withOidc.json()) as Record<string, unknown>)
    ).toContain('oidc')
  })

  it('validates session cookies on GET /api/auth/session and clears invalid ones', async () => {
    const empty = await handleAuthRequest(
      new Request(`${APP}/api/auth/session`)
    )
    expect(await empty.json()).toEqual({})

    const invalid = await handleAuthRequest(
      new Request(`${APP}/api/auth/session`, {
        headers: { cookie: 'next-auth.session-token=corrupted-jwe' },
      })
    )
    expect(await invalid.json()).toEqual({})
    expect(invalid.headers.getSetCookie()[0]).toContain('Max-Age=0')

    const validJwe = await encodeJwt({
      token: {
        id: 'u-1',
        sessionVersion: 2,
        sessionId: 'sess-1',
        authMethod: 'credentials',
      },
      secret: SECRET,
    })
    const ok = await handleAuthRequest(
      new Request(`${APP}/api/auth/session`, {
        headers: { cookie: `next-auth.session-token=${validJwe}` },
      })
    )
    expect(ok.status).toBe(200)
    const body = (await ok.json()) as {
      user: { id: string; permissions: string[] }
    }
    expect(body.user).toMatchObject({
      id: 'u-1',
      email: 'alex@example.test',
      permissions: expect.arrayContaining(['files.read', 'files.upload']),
    })
  })

  it('enforces CSRF on POST /api/auth/session and POST /api/auth/signout', async () => {
    const { csrfToken, cookieValue } = createCsrfToken(SECRET)
    const names = authCookieNames(false)
    const validJwe = await encodeJwt({
      token: {
        id: 'u-1',
        sessionVersion: 2,
        sessionId: 'sess-1',
        authMethod: 'credentials',
        name: 'Alex',
      },
      secret: SECRET,
    })

    const badUpdate = await handleAuthRequest(
      new Request(`${APP}/api/auth/session`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: `${names.sessionToken}=${validJwe}; ${names.csrfToken}=${cookieValue}`,
        },
        body: JSON.stringify({ csrfToken: 'wrong' }),
      })
    )
    expect(badUpdate.status).toBe(403)

    const goodUpdate = await handleAuthRequest(
      new Request(`${APP}/api/auth/session`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: `${names.sessionToken}=${validJwe}; ${names.csrfToken}=${cookieValue}`,
        },
        body: JSON.stringify({ csrfToken }),
      })
    )
    expect(goodUpdate.status).toBe(200)
    expect(
      ((await goodUpdate.json()) as { user: { id: string } }).user.id
    ).toBe('u-1')
    // The new cookie leaves out the name an earlier version copied into it.
    const [renewed] = goodUpdate.headers.getSetCookie()[0].split(';')
    const kept = await decodeJwt({
      token: renewed.slice(renewed.indexOf('=') + 1),
      secret: SECRET,
    })
    expect(kept).toMatchObject({ id: 'u-1', sessionId: 'sess-1' })
    expect(kept).not.toHaveProperty('name')

    const signout = await handleAuthRequest(
      new Request(`${APP}/api/auth/signout`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-auth-return-redirect': '1',
          cookie: `${names.sessionToken}.0=${validJwe.slice(0, 20)}; ${names.sessionToken}.1=${validJwe.slice(20)}; ${names.csrfToken}=${encodeURIComponent(cookieValue)}`,
        },
        body: new URLSearchParams({
          csrfToken,
          callbackUrl: '/auth/login?local=1',
        }).toString(),
      })
    )
    expect(signout.status).toBe(200)
    expect(await signout.json()).toEqual({
      url: `${APP}/auth/login?local=1`,
    })
    expect(db.browserSession.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'sess-1', userId: 'u-1', revokedAt: null },
      })
    )
    const cleared = signout.headers.getSetCookie()
    expect(cleared.some((c) => c.startsWith(`${names.sessionToken}=;`))).toBe(
      true
    )
    expect(cleared.some((c) => c.startsWith(`${names.sessionToken}.0=;`))).toBe(
      true
    )
    expect(cleared.some((c) => c.startsWith(`${names.sessionToken}.1=;`))).toBe(
      true
    )
  })

  it.each([
    ['session', 'application/json'],
    ['signout', 'application/x-www-form-urlencoded'],
    ['signin/oidc', 'application/x-www-form-urlencoded'],
    ['callback/credentials', 'application/x-www-form-urlencoded'],
  ])('stops reading a large body on POST /api/auth/%s', async (path, type) => {
    const { cookieValue } = createCsrfToken(SECRET)
    let sent = 0
    const response = await handleAuthRequest(
      new Request(`${APP}/api/auth/${path}`, {
        method: 'POST',
        headers: {
          'content-type': type,
          cookie: `${authCookieNames(false).csrfToken}=${cookieValue}`,
        },
        body: new ReadableStream({
          pull(controller) {
            if (sent === 64) return controller.close()
            sent++
            controller.enqueue(new Uint8Array(64 * 1024).fill(97))
          },
        }),
        duplex: 'half',
      } as RequestInit)
    )
    expect(response.status).toBe(413)
    expect(await response.json()).toEqual({
      error: 'Request body is too large.',
    })
    expect(sent).toBeLessThan(10)
  })

  it('reads a sign-in form with the largest passkey response', async () => {
    const { csrfToken, cookieValue } = createCsrfToken(SECRET)
    const passkey = credentialSignIns.find(({ id }) => id === 'passkey')!
    const authorize = vi.spyOn(passkey, 'authorize').mockResolvedValueOnce(null)
    const response = '"'.repeat(64 * 1024)
    const answer = await handleAuthRequest(
      new Request(`${APP}/api/auth/callback/passkey`, {
        method: 'POST',
        headers: {
          cookie: `${authCookieNames(false).csrfToken}=${cookieValue}`,
        },
        body: new URLSearchParams({ csrfToken, json: 'true', response }),
      })
    )
    expect(answer.status).toBe(401)
    expect(authorize.mock.lastCall?.[0]).toMatchObject({ response })
    authorize.mockRestore()
  })

  it('redirects /api/auth/error to /auth/login preserving query parameters', async () => {
    const response = await handleAuthRequest(
      new Request(`${APP}/api/auth/error?error=OidcNoEmail`)
    )
    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe(
      '/auth/login?error=OidcNoEmail'
    )
  })

  it.each([
    ['/api/auth/signin', 'callbackUrl=http%3A%2F%2Flocalhost%3A3000'],
    [
      '/api/auth/signin?callbackUrl=%2Fdashboard%2Ffiles&error=SessionRequired',
      'callbackUrl=http%3A%2F%2Flocalhost%3A3000%2Fdashboard%2Ffiles&error=SessionRequired',
    ],
    [
      '/api/auth/signin/credentials',
      'callbackUrl=http%3A%2F%2Flocalhost%3A3000&error=credentials',
    ],
    [
      '/api/auth/signin/oidc?callbackUrl=https%3A%2F%2Fevil.example.test%2F',
      'callbackUrl=http%3A%2F%2Flocalhost%3A3000&error=oidc',
    ],
  ])(
    'GET %s leads to the sign-in page as next-auth did',
    async (path, query) => {
      const response = await handleAuthRequest(new Request(`${APP}${path}`))
      expect(response.status).toBe(302)
      expect(response.headers.get('location')).toBe(`/auth/login?${query}`)
      expect(response.headers.getSetCookie()).toEqual([])
      expect(mocks.config).not.toHaveBeenCalled()
    }
  )

  it('GET /api/auth/signin falls back to the callback URL cookie', async () => {
    const response = await handleAuthRequest(
      new Request(`${APP}/api/auth/signin`, {
        headers: {
          cookie: `${authCookieNames(false).callbackUrl}=${encodeURIComponent(`${APP}/dashboard/settings`)}`,
        },
      })
    )
    expect(response.headers.get('location')).toBe(
      '/auth/login?callbackUrl=http%3A%2F%2Flocalhost%3A3000%2Fdashboard%2Fsettings'
    )
  })

  it.each([
    ['/日本?q=é#😀', '/%E6%97%A5%E6%9C%AC?q=%C3%A9#%F0%9F%98%80'],
    ['/a\r\nX-Added: 1', '/aX-Added:%201'],
    ['/a\0b\x7f', '/a%00b%7F'],
  ])('signs out to the callback path %j', async (callbackUrl, path) => {
    const { csrfToken, cookieValue } = createCsrfToken(SECRET)
    const response = await handleAuthRequest(
      new Request(`${APP}/api/auth/signout`, {
        method: 'POST',
        headers: {
          cookie: `${authCookieNames(false).csrfToken}=${cookieValue}`,
        },
        body: new URLSearchParams({ csrfToken, callbackUrl }),
      })
    )
    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe(`${APP}${path}`)
  })

  it('rejects credentials callback with 403 on missing CSRF and returns 401 on invalid credentials', async () => {
    const { csrfToken, cookieValue } = createCsrfToken(SECRET)
    const names = authCookieNames(false)

    const noCsrf = await handleAuthRequest(
      new Request(`${APP}/api/auth/callback/credentials`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-auth-return-redirect': '1',
        },
        body: new URLSearchParams({
          email: 'alex@example.test',
          password: 'wrong',
        }).toString(),
      })
    )
    expect(noCsrf.status).toBe(403)

    const authorizeSpy = vi
      .spyOn(credentialSignIns[0], 'authorize')
      .mockResolvedValueOnce(null)

    const invalid = await handleAuthRequest(
      new Request(`${APP}/api/auth/callback/credentials`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-auth-return-redirect': '1',
          cookie: `${names.csrfToken}=${cookieValue}`,
        },
        body: new URLSearchParams({
          csrfToken,
          email: 'alex@example.test',
          password: 'wrong',
        }).toString(),
      })
    )
    authorizeSpy.mockRestore()
    expect(invalid.status).toBe(401)
    expect(await invalid.json()).toEqual({
      url: `${APP}/auth/login?error=CredentialsSignin`,
    })
  })

  describe('while the database fails', () => {
    const failure = new Error("Can't reach database server at `db:5432`")

    async function sessionRequest() {
      const token = await encodeJwt({
        token: { id: 'u-1', sessionVersion: 2, sessionId: 'sess-1' },
        secret: SECRET,
      })
      return new Request(`${APP}/api/auth/session`, {
        headers: { cookie: `next-auth.session-token=${token}` },
      })
    }

    it('fails a session check, and signs out only a session that ended', async () => {
      db.browserSession.findFirst.mockRejectedValue(failure)
      await expect(handleAuthRequest(await sessionRequest())).rejects.toBe(
        failure
      )
      await expect(getServerSession(await sessionRequest())).rejects.toBe(
        failure
      )

      db.browserSession.findFirst.mockResolvedValue(null)
      const ended = await handleAuthRequest(await sessionRequest())
      expect(await ended.json()).toEqual({})
      expect(ended.headers.getSetCookie()[0]).toContain('Max-Age=0')
      expect(await getServerSession(await sessionRequest())).toBeNull()
    })

    it.each([
      ['credentials', { email: 'alex@example.test', password: 'right' }],
      ['passkey', { challengeId: 'c-1', response: '{"id":"key"}' }],
      [
        'passkey-recovery',
        { email: 'alex@example.test', code: 'FPK-AAAAA-AAAAA' },
      ],
    ])(
      'fails a %s sign-in without calling it refused',
      async (provider, input) => {
        db.$queryRaw.mockRejectedValue(failure)
        db.$transaction.mockRejectedValue(failure)
        const { csrfToken, cookieValue } = createCsrfToken(SECRET)
        await expect(
          handleAuthRequest(
            new Request(`${APP}/api/auth/callback/${provider}`, {
              method: 'POST',
              headers: {
                'content-type': 'application/x-www-form-urlencoded',
                cookie: `${authCookieNames(false).csrfToken}=${cookieValue}`,
              },
              body: new URLSearchParams({ csrfToken, ...input }).toString(),
            })
          )
        ).rejects.toBe(failure)
        expect(mocks.recordAudit).not.toHaveBeenCalled()
      }
    )
  })

  it('refuses a sign-in whose account ended its sessions meanwhile', async () => {
    // The password was checked under version 1; the account is at 2 by now.
    const authorize = vi
      .spyOn(credentialSignIns[0], 'authorize')
      .mockResolvedValueOnce({ id: 'u-1', sessionVersion: 1 })
    db.$transaction.mockImplementationOnce(
      (run: (tx: typeof db) => Promise<unknown>) => run(db)
    )
    db.$queryRaw.mockResolvedValueOnce([])
    const { csrfToken, cookieValue } = createCsrfToken(SECRET)
    const response = await handleAuthRequest(
      new Request(`${APP}/api/auth/callback/credentials`, {
        method: 'POST',
        headers: {
          cookie: `${authCookieNames(false).csrfToken}=${cookieValue}`,
        },
        body: new URLSearchParams({ csrfToken, json: 'true' }),
      })
    )
    authorize.mockRestore()
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({
      url: `${APP}/auth/login?error=CredentialsSignin`,
    })
    expect(response.headers.getSetCookie()).toEqual([])
    expect(db.browserSession.create).not.toHaveBeenCalled()
  })

  it('reads and memoizes session in getServerSession via RequestContext ALS', async () => {
    const validJwe = await encodeJwt({
      token: {
        id: 'u-1',
        sessionVersion: 2,
        sessionId: 'sess-1',
        authMethod: 'credentials',
      },
      secret: SECRET,
    })

    const req = new Request(`${APP}/dashboard`, {
      headers: { cookie: `next-auth.session-token=${validJwe}` },
    })

    const [first, second] = await withRequestContext(req, undefined, () =>
      Promise.all([getServerSession(), getServerSession()])
    )
    expect(first).toBe(second)
    expect(first?.user).toMatchObject({ id: 'u-1', email: 'alex@example.test' })
    expect(db.user.findUnique).toHaveBeenCalledOnce()
    expect(db.browserSession.findFirst).toHaveBeenCalledOnce()
  })
})
