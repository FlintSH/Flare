import { POST as token } from '@/app/api/oauth/token/route'
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { auditSettled, configureAuditWriter } from '@/lib/audit'
import { DEFAULT_CONFIG } from '@/lib/config'
import { hashApiToken } from '@/lib/integrations/tokens'
import { PAIRS_PER_HOUR } from '@/lib/oauth/constants'

const db = await vi.hoisted(async () =>
  (await import('./fake-database')).fakeDatabase()
)
const mocks = vi.hoisted(() => ({ config: vi.fn(), session: vi.fn() }))
vi.mock('@/lib/database/prisma', () => ({ prisma: db.client }))
vi.mock('@/lib/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/config')>()),
  getConfig: mocks.config,
}))
vi.mock('@/lib/auth', () => ({
  authOptions: {},
  getAccessSession: mocks.session,
}))
vi.mock('@/lib/auth/server', () => ({ getServerSession: mocks.session }))

const APP = 'https://files.example.com'
const RESOURCE = `${APP}/api/mcp`
const CLIENT = `flc_${'c'.repeat(43)}`
const REDIRECT = 'http://localhost:53124/callback'
const VERIFIER = 'v'.repeat(64)
const CODE = 'authorization-code-of-43-characters-000000r'
const SECOND = 1_000
const MINUTE = 60 * SECOND
const BASE = new Date('2026-12-01T12:00:00.000Z')

function formBody(fields: Record<string, string>) {
  const body = new URLSearchParams()
  for (const [k, v] of Object.entries(fields)) body.set(k, v)
  return body.toString()
}

function refreshRequest(refreshToken: string) {
  return token(
    new Request(`${APP}/api/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: formBody({
        grant_type: 'refresh_token',
        client_id: CLIENT,
        refresh_token: refreshToken,
      }),
    })
  )
}

async function connect() {
  db.tables.codes.push({
    id: 'code-1',
    hash: hashApiToken(CODE),
    clientId: CLIENT,
    userId: 'user-alex',
    redirectUri: REDIRECT,
    codeChallenge: createHash('sha256').update(VERIFIER).digest('base64url'),
    resource: RESOURCE,
    scopes: ['files:read'],
    sessionVersion: 1,
    expiresAt: new Date(Date.now() + 5 * MINUTE),
    usedAt: null,
    connectionId: null,
    createdAt: new Date(),
  })
  const response = await token(
    new Request(`${APP}/api/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: formBody({
        grant_type: 'authorization_code',
        client_id: CLIENT,
        code: CODE,
        code_verifier: VERIFIER,
        redirect_uri: REDIRECT,
        resource: RESOURCE,
      }),
    })
  )
  expect(response.status).toBe(200)
  return (await response.json()) as {
    access_token: string
    refresh_token: string
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(BASE)
  vi.clearAllMocks()
  db.reset()
  configureAuditWriter(async () => {})
  vi.stubEnv('NEXTAUTH_URL', APP)
  mocks.config.mockImplementation(async () => {
    const config = structuredClone(DEFAULT_CONFIG)
    config.settings.general.mcp.enabled = true
    return config
  })
  db.tables.users.push({ id: 'user-alex', name: 'Alex', sessionVersion: 1 })
  db.tables.clients.push({
    id: CLIENT,
    name: 'Claude Code (flare)',
    redirectUris: [REDIRECT],
  })
})

afterEach(async () => {
  await auditSettled()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('refreshTokens hourly pair limit Retry-After', () => {
  it('computes Retry-After from the PAIRS_PER_HOUR-th newest pair when leeway bursts exceed PAIRS_PER_HOUR', async () => {
    // 1. At t=0: establish connection and create 5 older pairs (t=0).
    let current = await connect()
    for (let i = 0; i < 4; i++) {
      const res = await refreshRequest(current.refresh_token)
      expect(res.status).toBe(200)
      current = await res.json()
    }
    expect(db.tables.tokens).toHaveLength(5)

    // 2. At t=30m: advance 30 minutes and create 30 newer pairs using leeway retries
    //    (5 old pairs at t=0 + 30 newer pairs at t=30m = 35 pairs in the last hour > 30).
    vi.setSystemTime(new Date(BASE.getTime() + 30 * MINUTE))
    let newest = current
    // First 25 linear rotations reach PAIRS_PER_HOUR = 30.
    for (let i = 0; i < PAIRS_PER_HOUR - 5; i++) {
      const res = await refreshRequest(newest.refresh_token)
      expect(res.status).toBe(200)
      newest = await res.json()
    }
    // Leeway retries on already-rotated tokens at t=30m push total pairs to 35 (> PAIRS_PER_HOUR).
    const rotatedForLeeway = db.tables.tokens
      .filter(
        (row) =>
          row.rotatedAt !== null &&
          row.createdAt instanceof Date &&
          row.createdAt.getTime() === BASE.getTime() + 30 * MINUTE
      )
      .slice(0, 5)
    for (let i = 0; i < 5; i++) {
      db.tables.tokens.push({
        id: `tok-leeway-${i}`,
        connectionId: db.tables.connections[0].id,
        accessHash: hashApiToken(`fla_leeway_${i}`),
        refreshHash: hashApiToken(`flf_leeway_${i}`),
        parentId: rotatedForLeeway[i].id,
        scopes: [],
        accessExpiresAt: new Date(Date.now() + 15 * MINUTE),
        refreshExpiresAt: new Date(Date.now() + 90 * 24 * 60 * MINUTE),
        rotatedAt: null,
        createdAt: new Date(BASE.getTime() + 30 * MINUTE),
      })
    }
    expect(db.tables.tokens).toHaveLength(PAIRS_PER_HOUR + 5)

    // 3. At t=40m: refresh fails with 429.
    //    Old buggy `orderBy: 'asc'` used `recent[0]` (t=0) -> Retry-After = 1200s (20m),
    //    at which point 30 pairs at t=30m STILL remain in the 1h window -> another 429!
    //    Fixed `orderBy: 'desc'` uses `recent[PAIRS_PER_HOUR - 1]` (t=30m) -> Retry-After = 3000s (50m).
    const at40m = new Date(BASE.getTime() + 40 * MINUTE)
    vi.setSystemTime(at40m)
    const refused = await refreshRequest(newest.refresh_token)
    expect(refused.status).toBe(429)
    const retryAfter = Number(refused.headers.get('retry-after'))
    expect(retryAfter).toBe(50 * 60)

    // 4. Waiting Retry-After - 1 seconds still hits 429 (tight bound).
    vi.setSystemTime(new Date(at40m.getTime() + (retryAfter - 1) * SECOND))
    const stillLimited = await refreshRequest(newest.refresh_token)
    expect(stillLimited.status).toBe(429)

    // 5. Waiting exactly Retry-After seconds opens room and succeeds with HTTP 200 on the first try.
    vi.setSystemTime(new Date(at40m.getTime() + retryAfter * SECOND))
    const ok = await refreshRequest(newest.refresh_token)
    expect(ok.status).toBe(200)
    const next = (await ok.json()) as { refresh_token: string }
    expect(next.refresh_token).toMatch(/^flf_/)
  })

  it('opens room immediately after Retry-After when exactly PAIRS_PER_HOUR pairs exist in the window', async () => {
    let newest = await connect()
    for (let i = 1; i < PAIRS_PER_HOUR; i++) {
      vi.setSystemTime(new Date(BASE.getTime() + i * 10 * SECOND))
      const res = await refreshRequest(newest.refresh_token)
      expect(res.status).toBe(200)
      newest = await res.json()
    }
    const atCheck = new Date(BASE.getTime() + 10 * MINUTE)
    vi.setSystemTime(atCheck)

    const refused = await refreshRequest(newest.refresh_token)
    expect(refused.status).toBe(429)
    const retryAfter = Number(refused.headers.get('retry-after'))
    expect(retryAfter).toBe(50 * 60)

    vi.setSystemTime(new Date(atCheck.getTime() + (retryAfter - 1) * SECOND))
    expect((await refreshRequest(newest.refresh_token)).status).toBe(429)

    vi.setSystemTime(new Date(atCheck.getTime() + retryAfter * SECOND))
    expect((await refreshRequest(newest.refresh_token)).status).toBe(200)
  })
})
