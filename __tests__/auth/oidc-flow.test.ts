import type { BrowserSession, User } from '@prisma/client'
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { createServer } from 'node:http'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { signInWithSso } from '@/lib/auth/client'
import { handleAuthRequest } from '@/lib/auth/handler'
import { clearOidcDiscoveryCache } from '@/lib/auth/oidc'
import type { FlareConfig } from '@/lib/config'
import { prisma } from '@/lib/database/prisma'
import { type RoleSummary } from '@/lib/permissions/catalog'
import { withRequestScope } from '@/lib/runtime/request-scope'

vi.mock('@/lib/audit', () => ({ recordAudit: vi.fn(), setAuditActor: vi.fn() }))

const logs = vi.hoisted(() => ({ error: vi.fn() }))
vi.mock('@/lib/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/logger')>()
  return {
    ...actual,
    createLogger: (name: string) =>
      name === 'auth'
        ? { error: logs.error, warn: vi.fn(), info: vi.fn(), debug: vi.fn() }
        : actual.createLogger(name),
  }
})

vi.mock('@/lib/email/config', async () => {
  const { DEFAULT_EMAIL_CONFIG } = await import('@/lib/email/schema')
  return { getEmailConfig: async () => DEFAULT_EMAIL_CONFIG }
})

type StoredUser = Pick<
  User,
  | 'id'
  | 'email'
  | 'name'
  | 'sessionVersion'
  | 'image'
  | 'password'
  | 'emailVerified'
  | 'oidcSubject'
  | 'uploadToken'
  | 'urlId'
> & { roles: RoleSummary[] }
type UserWhere = Partial<
  Pick<StoredUser, 'id' | 'email' | 'oidcSubject' | 'urlId'>
>
type CreateUserData = Pick<StoredUser, 'urlId' | 'uploadToken'> &
  Partial<Omit<StoredUser, 'id' | 'sessionVersion' | 'roles'>> & {
    roles?: { connect: { id: string }[] }
  }
type OidcSettings = FlareConfig['settings']['general']['oidc']

const db = vi.hoisted(() => {
  const oidc: OidcSettings = {
    enabled: true,
    issuer: '',
    clientId: 'test-client',
    clientSecret: 'test-secret',
    buttonText: 'SSO',
    autoProvision: true,
    requireEmailVerified: true,
    enforceSso: false,
  }
  return {
    rows: [] as StoredUser[],
    sessions: [] as BrowserSession[],
    oidc,
    create: vi.fn(),
    update: vi.fn(),
  }
})

// Storage is simulated; the application resolver, user creation, NextAuth
// callbacks, cookie handling, and OIDC discovery/token validation are real.
vi.mock('@/lib/database/prisma', async () => {
  const { DEFAULT_PERMISSIONS } = await import('@/lib/permissions/catalog')
  const roles = [
    {
      id: 'everyone',
      name: 'Everyone',
      description: '',
      color: '#64748b',
      position: 0,
      systemKey: 'everyone',
      permissions: [...DEFAULT_PERMISSIONS],
    },
    {
      id: 'admin',
      name: 'Admin',
      description: '',
      color: '#ef4444',
      position: 100,
      systemKey: 'administrator',
      permissions: ['administrator'],
    },
  ]
  const role = {
    findUnique: vi.fn(
      async ({ where }: { where: { systemKey: string } }) =>
        roles.find((role) => role.systemKey === where.systemKey) ?? null
    ),
    upsert: vi.fn(async ({ where }: { where: { systemKey: string } }) =>
      roles.find((role) => role.systemKey === where.systemKey)
    ),
  }
  type AnyCase = { equals: string; mode: 'insensitive' }
  const usesAddress = (row: StoredUser, { equals }: AnyCase) =>
    row.email?.toLowerCase() === equals.replace(/\\(.)/g, '$1').toLowerCase()
  const user = {
    findUnique: vi.fn(async ({ where }: { where: UserWhere }) => {
      const row = db.rows.find((candidate) =>
        Object.entries(where).every(
          ([key, value]) => candidate[key as keyof UserWhere] === value
        )
      )
      return row ? { ...row } : null
    }),
    count: vi.fn(async () => db.rows.length),
    // Setup status asks for any account; address claims for one using an address.
    findFirst: vi.fn(
      async ({
        where,
      }: {
        where?: { email?: AnyCase; id?: { not: string } }
      } = {}) => {
        const row = db.rows.find(
          (candidate) =>
            (!where?.email || usesAddress(candidate, where.email)) &&
            candidate.id !== where?.id?.not
        )
        return row ? { id: row.id } : null
      }
    ),
    // Accounts using an address, or holding a URL ID a new account could draw.
    findMany: vi.fn(
      async ({
        where,
      }: {
        where: { email: AnyCase } | { OR: [{ urlId: { in: string[] } }] }
      }) =>
        db.rows
          .filter((row) =>
            'email' in where
              ? usesAddress(row, where.email)
              : where.OR[0].urlId.in.includes(row.urlId)
          )
          .map((row) => ({ id: row.id, urlId: row.urlId, vanityId: null }))
    ),
    create: vi.fn(async ({ data }: { data: CreateUserData }) => {
      db.create(data)
      const row: StoredUser = {
        id: `user-${db.rows.length}`,
        email: data.email ?? null,
        name: data.name ?? null,
        roles: roles.filter((role) =>
          data.roles?.connect.some((item) => item.id === role.id)
        ),
        sessionVersion: 1,
        image: data.image ?? null,
        password: data.password ?? null,
        emailVerified: data.emailVerified ?? null,
        oidcSubject: data.oidcSubject ?? null,
        uploadToken: data.uploadToken,
        urlId: data.urlId,
      }
      db.rows.push(row)
      return { ...row }
    }),
    update: vi.fn(
      async ({
        where,
        data,
      }: {
        where: { id: string }
        data: Partial<StoredUser>
      }) => {
        db.update(data)
        const row = db.rows.find((candidate) => candidate.id === where.id)
        if (!row) throw new Error(`Missing test user: ${where.id}`)
        Object.assign(row, data)
        return { ...row }
      }
    ),
  }
  const browserSession = {
    create: vi.fn(async ({ data }: { data: Partial<BrowserSession> }) => {
      const row = {
        id: `session-${db.sessions.length}`,
        createdAt: new Date(),
        lastSeenAt: new Date(),
        revokedAt: null,
        ...data,
      } as BrowserSession
      db.sessions.push(row)
      return { ...row }
    }),
    findFirst: vi.fn(
      async ({
        where,
      }: {
        where: {
          id: string
          userId: string
          sessionVersion: number
          revokedAt: null
          expiresAt: { gt: Date }
        }
      }) =>
        db.sessions.find(
          (row) =>
            row.id === where.id &&
            row.userId === where.userId &&
            row.sessionVersion === where.sessionVersion &&
            row.revokedAt === null &&
            row.expiresAt > where.expiresAt.gt
        ) || null
    ),
    updateMany: vi.fn(async () => ({ count: 0 })),
  }
  const loginAttempt = { create: vi.fn(async () => ({})) }
  return {
    prisma: {
      user,
      role,
      browserSession,
      loginAttempt,

      $transaction: async <T>(
        callback: (tx: {
          user: typeof user
          role: typeof role
          $executeRaw: ReturnType<typeof vi.fn>
        }) => T
      ) =>
        callback({
          user,
          role,
          browserSession,
          loginAttempt,
          $queryRaw: vi.fn(),
          $executeRaw: vi.fn(),
        } as never),
    },
  }
})

// As in the app, `getConfig` keeps the settings a request read first and
// `readConfig` reads the saved ones.
vi.mock('@/lib/config', async () => {
  const { oncePerRequest } = await import('@/lib/runtime/request-scope')
  const read = async () => ({ settings: { general: { oidc: { ...db.oidc } } } })
  return { getConfig: () => oncePerRequest('config', read), readConfig: read }
})

type AuthAction = 'csrf' | 'signin' | 'callback' | 'session'
interface AuthResponse {
  body?: Record<string, unknown>
  redirect?: string
}

interface IdTokenClaims {
  sub: string | number
  email?: string
  email_verified?: boolean
  name?: string
  iss?: string
  aud?: string | string[]
  [claim: string]: unknown
}

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
})
const jwk = {
  ...publicKey.export({ format: 'jwk' }),
  kid: 'test-key',
  use: 'sig',
  alg: 'RS256',
}
const callbackUrl = 'http://localhost:3000/dashboard'
const accessToken = 'test-access-token'
const codes = new Map<string, string>()
let issuer: string
let claims: IdTokenClaims
let discoveryExtra: Record<string, unknown> = {}
let userinfo: Record<string, unknown> | null = null
let badSignature = false
/** Runs while Flare waits for the token endpoint. */
let beforeTokens: (() => void) | null = null
const requests = { discovery: 0, token: 0, userinfo: 0 }

const server = createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json')
  if (req.url === '/.well-known/openid-configuration') {
    requests.discovery++
    res.end(
      JSON.stringify({
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        token_endpoint_auth_methods_supported: ['client_secret_basic'],
        code_challenge_methods_supported: ['S256'],
        ...discoveryExtra,
      })
    )
    return
  }
  if (req.url === '/jwks') {
    res.end(JSON.stringify({ keys: [jwk] }))
    return
  }
  if (req.url === '/userinfo') {
    requests.userinfo++
    if (req.headers.authorization !== `Bearer ${accessToken}` || !userinfo) {
      res.statusCode = 401
      res.end(JSON.stringify({ error: 'invalid_token' }))
      return
    }
    res.end(JSON.stringify(userinfo))
    return
  }
  if (req.url === '/token' && req.method === 'POST') {
    requests.token++
    beforeTokens?.()
    let body = ''
    for await (const chunk of req) body += chunk
    const params = new URLSearchParams(body)
    const code = params.get('code') ?? ''
    const challenge = createHash('sha256')
      .update(params.get('code_verifier') ?? '')
      .digest('base64url')
    if (
      challenge !== codes.get(code) ||
      req.headers.authorization !==
        `Basic ${Buffer.from('test-client:test-secret').toString('base64')}`
    ) {
      res.statusCode = 400
      res.end(
        JSON.stringify({
          error: 'invalid_grant',
          error_description: 'PKCE verification failed',
        })
      )
      return
    }
    codes.delete(code)
    const now = Math.floor(Date.now() / 1000)
    const payload: Record<string, unknown> = {
      iss: issuer,
      aud: 'test-client',
      iat: now,
      exp: now + 300,
      ...claims,
    }
    if (payload.at_hash === 'valid') {
      payload.at_hash = createHash('sha256')
        .update(accessToken)
        .digest()
        .subarray(0, 16)
        .toString('base64url')
    }
    const unsigned = [{ alg: 'RS256', kid: jwk.kid }, payload]
      .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
      .join('.')
    const signature = sign('RSA-SHA256', Buffer.from(unsigned), privateKey)
    if (badSignature) signature[0] ^= 255
    res.end(
      JSON.stringify({
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: 300,
        id_token: `${unsigned}.${signature.toString('base64url')}`,
      })
    )
    return
  }
  res.statusCode = 404
  res.end('{}')
})

function makeUser(overrides: Partial<StoredUser> = {}): StoredUser {
  const id = overrides.id ?? 'admin'
  return {
    id,
    email: 'admin@example.test',
    name: 'Admin',
    roles: [
      {
        id: 'admin',
        name: 'Admin',
        description: '',
        color: '#ef4444',
        position: 100,
        systemKey: 'administrator',
        permissions: ['administrator'],
      },
    ],
    sessionVersion: 1,
    image: null,
    password: null,
    emailVerified: null,
    oidcSubject: null,
    uploadToken: `${id}-upload-token`,
    urlId: `${id}-url-id`,
    ...overrides,
  }
}

function browser() {
  const cookies: Record<string, string> = {}
  /** Sends a same-origin request to the auth handler with this browser's cookies. */
  async function dispatch(
    url: URL,
    init: { method: string; headers?: HeadersInit; body?: string }
  ): Promise<Response> {
    const headers = new Headers(init.headers)
    headers.set('host', 'localhost:3000')
    const cookieHeader = Object.entries(cookies)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ')
    if (cookieHeader) headers.set('cookie', cookieHeader)
    const response = await withRequestScope(() =>
      handleAuthRequest(new Request(url.toString(), { ...init, headers }))
    )
    for (const header of response.headers.getSetCookie()) {
      const [pair, ...attrs] = header.split(';').map((part) => part.trim())
      const eqIndex = pair.indexOf('=')
      if (eqIndex <= 0) continue
      const name = pair.slice(0, eqIndex)
      const value = pair.slice(eqIndex + 1)
      if (attrs.some((attr) => attr.toLowerCase() === 'max-age=0')) {
        delete cookies[name]
      } else {
        cookies[name] = value
      }
    }
    return response
  }

  async function request(
    action: AuthAction,
    method: 'GET' | 'POST' = 'GET',
    providerId?: string,
    body: Record<string, string> = {},
    query: Record<string, string> = {}
  ): Promise<AuthResponse> {
    const url = new URL(
      `http://localhost:3000/api/auth/${action}${providerId ? `/${providerId}` : ''}`
    )
    for (const [k, v] of Object.entries(query)) {
      url.searchParams.set(k, v)
    }
    const response = await dispatch(
      url,
      method === 'POST'
        ? {
            method,
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams(body).toString(),
          }
        : { method }
    )
    const redirect = response.headers.get('location') ?? undefined
    const contentType = response.headers.get('content-type') ?? ''
    const parsedBody = contentType.includes('application/json')
      ? ((await response.json()) as Record<string, unknown>)
      : undefined
    return { body: parsedBody, redirect }
  }

  async function login(
    tamperState = false,
    callbackQuery: Record<string, string> = {}
  ) {
    const csrf = await request('csrf')
    const csrfToken = csrf.body?.csrfToken
    if (typeof csrfToken !== 'string') throw new Error('Missing CSRF token')
    const start = await request('signin', 'POST', 'oidc', {
      csrfToken,
      callbackUrl,
    })
    if (!start.redirect) throw new Error('Missing authorization redirect')
    const url = new URL(start.redirect)
    expect(url.origin).toBe(issuer)
    expect(url.pathname).toBe('/authorize')
    expect(url.searchParams.get('scope')).toBe('openid email profile')
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    const challenge = url.searchParams.get('code_challenge')
    const state = url.searchParams.get('state')
    if (!challenge || !state) throw new Error('Missing PKCE challenge or state')

    // Simulate the IdP authorization screen granting access. Discovery, token
    // exchange, PKCE verification, and signed ID token validation use HTTP.
    const code = randomUUID()
    codes.set(code, challenge)
    return request(
      'callback',
      'GET',
      'oidc',
      {},
      { code, state: tamperState ? 'wrong-state' : state, ...callbackQuery }
    )
  }
  /** Grants the authorization request an /authorize URL describes, as the IdP would. */
  function authorize(authorizationUrl: string) {
    const url = new URL(authorizationUrl)
    const challenge = url.searchParams.get('code_challenge')
    const state = url.searchParams.get('state')
    if (!challenge || !state) throw new Error('Missing PKCE challenge or state')
    const code = randomUUID()
    codes.set(code, challenge)
    return { code, state }
  }
  return { authorize, cookies, dispatch, login, request }
}

describe.sequential('OIDC protocol and application sign-in', () => {
  beforeAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Missing test issuer address')
    }
    issuer = `http://127.0.0.1:${address.port}`
    vi.stubEnv('NEXTAUTH_URL', 'http://localhost:3000')
    vi.stubEnv('NEXTAUTH_SECRET', 'isolated-test-session-secret')
  })

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
      server.closeAllConnections()
    })
    vi.unstubAllEnvs()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    clearOidcDiscoveryCache()
    db.rows = [makeUser()]
    db.sessions = []
    Object.assign(db.oidc, {
      enabled: true,
      issuer,
      autoProvision: true,
      requireEmailVerified: true,
    })
    claims = {
      sub: 'subject-1',
      email: 'person@example.test',
      email_verified: true,
      name: 'SSO User',
    }
    discoveryExtra = {}
    userinfo = null
    badSignature = false
    beforeTokens = null
    Object.assign(requests, { discovery: 0, token: 0, userinfo: 0 })
    codes.clear()
  })

  it('provisions a user through a signed PKCE exchange and invalidates a revoked session', async () => {
    const client = browser()
    expect((await client.login()).redirect).toBe(callbackUrl)
    expect((await client.request('session')).body?.user).toMatchObject({
      id: 'user-1',
      email: 'person@example.test',
      permissions: expect.arrayContaining(['files.read', 'files.upload']),
    })
    expect(db.rows[1]).toMatchObject({
      oidcSubject: `${issuer}|subject-1`,
      emailVerified: expect.any(Date),
      password: null,
      uploadToken: expect.any(String),
      urlId: expect.any(String),
    })
    expect(db.create).toHaveBeenCalledOnce()

    db.rows[1].sessionVersion++
    expect((await client.request('session')).body).toEqual({})
  })

  it('refreshes role grants and revocations in an existing browser session without storing them in cookies', async () => {
    const client = browser()
    expect((await client.login()).redirect).toBe(callbackUrl)
    expect((await client.request('session')).body?.user).toMatchObject({
      permissions: expect.arrayContaining(['files.read']),
    })
    db.rows[1].roles = [
      {
        id: 'moderator',
        name: 'Moderator',
        description: '',
        color: '#123abc',
        position: 20,
        systemKey: null,
        permissions: ['users.read'],
      },
    ]
    expect((await client.request('session')).body?.user).toMatchObject({
      permissions: expect.arrayContaining(['users.read']),
      roles: expect.arrayContaining([
        expect.objectContaining({ id: 'moderator' }),
      ]),
    })
    db.rows[1].roles = []
    const refreshed = (await client.request('session')).body?.user as {
      permissions: string[]
    }
    expect(refreshed.permissions).not.toContain('users.read')
  })

  it('resolves an existing subject after its email claim changes without rewriting the account', async () => {
    expect((await browser().login()).redirect).toBe(callbackUrl)
    const original = structuredClone(db.rows)
    claims.email = undefined
    claims.email_verified = false

    const returning = browser()
    expect((await returning.login()).redirect).toBe(callbackUrl)
    expect((await returning.request('session')).body?.user).toMatchObject({
      id: 'user-1',
      email: 'person@example.test',
    })
    expect(db.rows).toEqual(original)
    expect(db.create).toHaveBeenCalledOnce()
    expect(db.update).not.toHaveBeenCalled()
  })

  it.each(['state', 'signature', 'issuer', 'audience'] as const)(
    'rejects invalid %s before creating a user or session',
    async (invalid) => {
      if (invalid === 'signature') badSignature = true
      if (invalid === 'issuer') claims.iss = 'https://wrong.example.test'
      if (invalid === 'audience') claims.aud = 'wrong-client'
      const original = structuredClone(db.rows)
      const client = browser()

      expect((await client.login(invalid === 'state')).redirect).toContain(
        'error=OAuthCallback'
      )
      expect((await client.request('session')).body).toEqual({})
      expect(db.rows).toEqual(original)
      expect(db.create).not.toHaveBeenCalled()
      expect(db.update).not.toHaveBeenCalled()
      expect(logs.error).toHaveBeenCalledExactlyOnceWith(
        expect.stringMatching(/^SSO sign-in failed: \S/),
        undefined,
        { step: 'callback', code: 'OAuthCallback' }
      )
    }
  )

  it('refuses an ID token whose at_hash is for another access token before creating a user', async () => {
    claims.at_hash = 'AAAAAAAAAAAAAAAAAAAAAA'
    const client = browser()

    expect((await client.login()).redirect).toBe(
      '/auth/login?error=OAuthCallback'
    )
    expect((await client.request('session')).body).toEqual({})
    expect(db.rows).toHaveLength(1)
    expect(db.create).not.toHaveBeenCalled()
    expect(logs.error).toHaveBeenCalledExactlyOnceWith(
      'SSO sign-in failed: OIDC ID token at_hash does not match the access token',
      undefined,
      { step: 'callback', code: 'OAuthCallback' }
    )
  })

  it('accepts an ID token with the at_hash of the access token', async () => {
    claims.at_hash = 'valid'
    expect((await browser().login()).redirect).toBe(callbackUrl)
    expect(db.rows[1]).toMatchObject({ oidcSubject: `${issuer}|subject-1` })
    expect(logs.error).not.toHaveBeenCalled()
  })

  describe('authorization response iss parameter (RFC 9207)', () => {
    it('refuses a response naming another issuer before redeeming its code', async () => {
      const client = browser()

      expect(
        (await client.login(false, { iss: 'https://evil.example.test' }))
          .redirect
      ).toBe('/auth/login?error=OAuthCallback')
      expect(requests.token).toBe(0)
      expect(db.create).not.toHaveBeenCalled()
      expect(logs.error).toHaveBeenCalledExactlyOnceWith(
        `SSO sign-in failed: OIDC authorization response iss https://evil.example.test is not the issuer ${issuer}`,
        undefined,
        { step: 'callback', code: 'OAuthCallback' }
      )
    })

    it('requires it from a provider that advertises it', async () => {
      discoveryExtra = { authorization_response_iss_parameter_supported: true }

      expect((await browser().login()).redirect).toBe(
        '/auth/login?error=OAuthCallback'
      )
      expect(requests.token).toBe(0)
      expect((await browser().login(false, { iss: issuer })).redirect).toBe(
        callbackUrl
      )
      expect(requests.token).toBe(1)
    })

    it('accepts a matching one from a provider that does not advertise it', async () => {
      expect((await browser().login(false, { iss: issuer })).redirect).toBe(
        callbackUrl
      )
    })
  })

  it('keeps accounts linked through a numeric subject signing in, and links new ones the same way', async () => {
    db.rows.push(
      makeUser({
        id: 'numeric',
        email: 'numeric@example.test',
        roles: [],
        oidcSubject: `${issuer}|12345`,
      })
    )
    claims = { sub: 12345, email: 'numeric@example.test', email_verified: true }
    const returning = browser()

    expect((await returning.login()).redirect).toBe(callbackUrl)
    expect((await returning.request('session')).body?.user).toMatchObject({
      id: 'numeric',
    })
    expect(db.create).not.toHaveBeenCalled()

    claims = { sub: 67890, email: 'new@example.test', email_verified: true }
    expect((await browser().login()).redirect).toBe(callbackUrl)
    expect(db.rows.at(-1)).toMatchObject({
      email: 'new@example.test',
      oidcSubject: `${issuer}|67890`,
    })
  })

  it.each(['9007199254740992', '9007199254740993'])(
    'refuses the numeric subject %s, which JSON reads as the same number as another',
    async (sub) => {
      claims = {
        sub: Number(sub),
        email: `${sub}@example.test`,
        email_verified: true,
      }

      expect((await browser().login()).redirect).toBe(
        '/auth/login?error=OAuthCallback'
      )
      expect(db.create).not.toHaveBeenCalled()
    }
  )

  it('answers claims the database cannot store with the sign-in page, or without them', async () => {
    claims.sub = 'subject\0'
    expect((await browser().login()).redirect).toBe(
      '/auth/login?error=OAuthCallback'
    )
    claims = { ...claims, sub: 'subject-1', email: 'per\0son@example.test' }
    expect((await browser().login()).redirect).toBe(
      '/auth/login?error=OidcNoEmail'
    )
    expect(db.create).not.toHaveBeenCalled()

    // A provider that cuts names at a fixed length can split an emoji.
    claims = { ...claims, email: 'person@example.test', name: 'Ana \ud83d' }
    expect((await browser().login()).redirect).toBe(callbackUrl)
    expect(db.rows.at(-1)).toMatchObject({ name: 'person' })
  })

  describe('email from the userinfo endpoint', () => {
    beforeEach(() => {
      discoveryExtra = { userinfo_endpoint: `${issuer}/userinfo` }
      // email_verified without an address vouches for nothing.
      claims = { sub: 'subject-1', email_verified: true, name: 'SSO User' }
    })

    it.each([
      { case: 'false', email_verified: false },
      { case: 'missing', email_verified: undefined },
    ])(
      'treats the address as unverified when userinfo email_verified is $case',
      async ({ email_verified }) => {
        userinfo = {
          sub: 'subject-1',
          email: 'person@example.test',
          email_verified,
        }

        expect((await browser().login()).redirect).toBe(
          '/auth/login?error=OidcEmailUnverified'
        )
        expect(requests.userinfo).toBe(1)
        expect(db.create).not.toHaveBeenCalled()

        db.oidc.requireEmailVerified = false
        expect((await browser().login()).redirect).toBe(callbackUrl)
        expect(db.rows[1]).toMatchObject({
          email: 'person@example.test',
          emailVerified: null,
        })
      }
    )

    it('provisions with an address userinfo marks verified', async () => {
      userinfo = {
        sub: 'subject-1',
        email: 'person@example.test',
        email_verified: true,
      }

      expect((await browser().login()).redirect).toBe(callbackUrl)
      expect(db.rows[1]).toMatchObject({
        email: 'person@example.test',
        emailVerified: expect.any(Date),
      })
    })

    it('ignores userinfo for another subject', async () => {
      userinfo = {
        sub: 'subject-2',
        email: 'person@example.test',
        email_verified: true,
      }

      expect((await browser().login()).redirect).toBe(
        '/auth/login?error=OidcNoEmail'
      )
      expect(db.create).not.toHaveBeenCalled()
    })
  })

  it('logs why the provider or the token endpoint refused, without codes or secrets', async () => {
    const client = browser()
    expect(
      (
        await client.request(
          'callback',
          'GET',
          'oidc',
          {},
          {
            error: 'access_denied',
            error_description: 'The person declined',
            state: 'some-state',
          }
        )
      ).redirect
    ).toBe('/auth/login?error=OAuthCallback')
    expect(logs.error).toHaveBeenLastCalledWith(
      'SSO sign-in failed: the provider answered access_denied (The person declined)',
      undefined,
      { step: 'callback', code: 'OAuthCallback' }
    )

    const csrf = await client.request('csrf')
    const start = await client.request('signin', 'POST', 'oidc', {
      csrfToken: String(csrf.body?.csrfToken),
      callbackUrl,
    })
    const { state } = client.authorize(String(start.redirect))
    expect(
      (
        await client.request(
          'callback',
          'GET',
          'oidc',
          {},
          { code: 'code-the-provider-never-issued', state }
        )
      ).redirect
    ).toBe('/auth/login?error=OAuthCallback')
    expect(logs.error).toHaveBeenLastCalledWith(
      'SSO sign-in failed: OIDC token exchange failed with status 400: invalid_grant (PKCE verification failed)',
      undefined,
      { step: 'callback', code: 'OAuthCallback' }
    )
    const logged = JSON.stringify(logs.error.mock.calls)
    for (const secret of [
      'test-secret',
      'code-the-provider-never-issued',
      state,
      ...Object.values(client.cookies),
    ]) {
      expect(logged).not.toContain(secret)
    }
  })

  it('refuses a sign-in whose session ended before it was finished', async () => {
    vi.mocked(prisma.browserSession.findFirst).mockResolvedValueOnce(null)
    const client = browser()
    expect((await client.login()).redirect).toBe(
      '/auth/login?error=OAuthCallback'
    )
    expect((await client.request('session')).body).toEqual({})
    expect(logs.error).toHaveBeenCalledOnce()
  })

  it.each([
    ['authorization_endpoint', 'javascript:alert(document.domain)//'],
    ['authorization_endpoint', 'data:text/html,<script>alert(1)</script>'],
    ['authorization_endpoint', '/authorize'],
    ['token_endpoint', 'file:///etc/hostname'],
    ['jwks_uri', 'data:application/json,{"keys":[]}'],
  ])(
    'never starts a sign-in when discovery gives %s as %s',
    async (endpoint, address) => {
      discoveryExtra = { [endpoint]: address }
      const client = browser()
      const csrfToken = String((await client.request('csrf')).body?.csrfToken)

      expect(
        (
          await client.request('signin', 'POST', 'oidc', {
            csrfToken,
            callbackUrl,
          })
        ).redirect
      ).toBe('/auth/login?error=OAuthSignin')
      expect(logs.error.mock.calls.map(([line]) => line)).toEqual([
        'SSO sign-in failed: OIDC discovery document is missing required endpoints, or one is not an http or https address',
      ])
    }
  )

  it('refuses to start a sign-in without the CSRF token', async () => {
    const client = browser()
    await client.request('csrf')

    expect(
      (await client.request('signin', 'POST', 'oidc', { callbackUrl })).redirect
    ).toBe('http://localhost:3000/auth/login?csrf=true')
    expect(requests.discovery).toBe(0)
  })

  it('signs in with one click on the SSO button', async () => {
    const client = browser()
    const assign = vi.fn()
    const providerFetch = globalThis.fetch
    vi.stubGlobal('window', {
      location: {
        href: 'http://localhost:3000/auth/login',
        origin: 'http://localhost:3000',
        assign,
      },
    })
    vi.stubGlobal(
      'fetch',
      async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = new URL(
          input instanceof Request ? input.url : String(input),
          'http://localhost:3000'
        )
        if (url.origin !== 'http://localhost:3000') {
          return providerFetch(input, init)
        }
        return client.dispatch(url, {
          method: init.method ?? 'GET',
          headers: init.headers,
          body: typeof init.body === 'string' ? init.body : undefined,
        })
      }
    )
    try {
      await signInWithSso('/dashboard')
    } finally {
      vi.unstubAllGlobals()
    }

    expect(assign).toHaveBeenCalledOnce()
    const authorizationUrl = String(assign.mock.calls[0][0])
    expect(authorizationUrl.startsWith(`${issuer}/authorize?`)).toBe(true)
    const { code, state } = client.authorize(authorizationUrl)
    expect(
      (await client.request('callback', 'GET', 'oidc', {}, { code, state }))
        .redirect
    ).toBe(callbackUrl)
    expect((await client.request('session')).body?.user).toMatchObject({
      email: 'person@example.test',
    })
  })

  it.each<{
    condition: string
    claims: Partial<IdTokenClaims>
    config: Partial<OidcSettings>
    error: string
  }>([
    {
      condition: 'unverified email',
      claims: { email_verified: false },
      config: {},
      error: 'OidcEmailUnverified',
    },
    {
      condition: 'missing email',
      claims: { email: undefined },
      config: {},
      error: 'OidcNoEmail',
    },
    {
      condition: 'disabled provisioning',
      claims: {},
      config: { autoProvision: false },
      error: 'OidcNotProvisioned',
    },
  ])('denies $condition with the expected login error', async (testCase) => {
    Object.assign(claims, testCase.claims)
    Object.assign(db.oidc, testCase.config)
    const client = browser()

    expect((await client.login()).redirect).toBe(
      `/auth/login?error=${testCase.error}`
    )
    expect((await client.request('session')).body).toEqual({})
    expect(db.rows).toHaveLength(1)
    expect(db.create).not.toHaveBeenCalled()
    expect(db.update).not.toHaveBeenCalled()
  })

  it.each<[string, Partial<OidcSettings>, string]>([
    [
      'automatic sign-up is turned off',
      { autoProvision: false },
      'OidcNotProvisioned',
    ],
    [
      'verified addresses become required',
      { requireEmailVerified: true },
      'OidcEmailUnverified',
    ],
    ['SSO is turned off', { enabled: false }, 'OAuthCallback'],
    [
      'the issuer changes',
      { issuer: 'https://next.example.test' },
      'OAuthCallback',
    ],
  ])(
    'signs nobody in when %s while the provider answers',
    async (_change, change, error) => {
      db.oidc.requireEmailVerified = false
      claims.email_verified = false
      // The same subject at the next provider is somebody else.
      db.rows.push(
        makeUser({
          id: 'next-provider',
          email: 'other@example.test',
          oidcSubject: 'https://next.example.test|subject-1',
        })
      )
      beforeTokens = () => Object.assign(db.oidc, change)
      const client = browser()

      expect((await client.login()).redirect).toBe(`/auth/login?error=${error}`)
      expect(requests.token).toBe(1)
      expect((await client.request('session')).body).toEqual({})
      expect(db.create).not.toHaveBeenCalled()
    }
  )

  it.each(['preclaimed local account', 'existing SSO account'] as const)(
    'denies access on an email collision with a %s without modifying credentials or identity',
    async (accountKind) => {
      db.rows.push(
        makeUser({
          id: 'existing',
          email: claims.email,
          name: 'Existing User',
          roles: [],
          sessionVersion: 7,
          password: 'existing-password-hash',
          oidcSubject:
            accountKind === 'existing SSO account'
              ? `${issuer}|original-subject`
              : null,
          uploadToken: 'existing-secret-upload-token',
          urlId: 'existing-url-id',
        })
      )
      const original = structuredClone(db.rows)
      const client = browser()

      expect((await client.login()).redirect).toBe(
        '/auth/login?error=OidcAccountExists'
      )
      expect((await client.request('session')).body).toEqual({})
      expect(db.rows).toEqual(original)
      expect(db.create).not.toHaveBeenCalled()
      expect(db.update).not.toHaveBeenCalled()
    }
  )

  it('provisions a distinct identity when another issuer uses the same subject with a different email', async () => {
    db.rows.push(
      makeUser({
        id: 'other-issuer',
        email: 'other@example.test',
        oidcSubject: 'https://other.example.test|subject-1',
      })
    )
    const otherAccount = structuredClone(db.rows[1])
    const client = browser()

    expect((await client.login()).redirect).toBe(callbackUrl)
    expect((await client.request('session')).body?.user).toMatchObject({
      id: 'user-2',
      email: 'person@example.test',
    })
    expect(db.rows[1]).toEqual(otherAccount)
    expect(db.rows[2].oidcSubject).toBe(`${issuer}|subject-1`)
  })
})
