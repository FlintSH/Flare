import { POST as register } from '@/app/api/auth/register/route'
import { beforeEach, expect, it, vi } from 'vitest'

import { DEFAULT_CONFIG } from '@/lib/config'
import { limitEmailRequest } from '@/lib/email/rate-limit'
import { DEFAULT_EMAIL_CONFIG } from '@/lib/email/schema'

const state = vi.hoisted(() => ({
  open: true,
  counts: new Map<string, number>(),
}))
const config = () => {
  const value = structuredClone(DEFAULT_CONFIG)
  value.settings.general.registrations.enabled = state.open
  return value
}
// Every window stays open for the whole test.
vi.mock('@/lib/security/database-limit', () => ({
  consumeLimit: async (_: string, key: string, limit: number, wait: number) => {
    const count = (state.counts.get(key) ?? 0) + 1
    state.counts.set(key, count)
    return { allowed: count <= limit, resetsIn: wait }
  },
}))
vi.mock('@/lib/audit', async (original) => ({
  ...(await original<object>()),
  recordAudit: vi.fn(async () => {}),
}))
vi.mock('@/lib/security/rate-limit', () => ({
  rateLimit: async () => null,
  authLimiter: {},
}))
vi.mock('@/lib/config', async (original) => ({
  ...(await original<object>()),
  getConfig: async () => config(),
  readConfig: async () => config(),
}))
vi.mock('@/lib/email/config', () => ({
  getEmailConfig: async () => ({
    ...DEFAULT_EMAIL_CONFIG,
    enabled: true,
    recovery: { ...DEFAULT_EMAIL_CONFIG.recovery, enabled: true },
  }),
}))
vi.mock('@/lib/setup/status', () => ({ isSetupComplete: async () => true }))
vi.mock('@/lib/security/password-hash', () => ({
  hashPassword: async () => 'bcrypt-hash',
}))
vi.mock('@/lib/users/create-account', async (original) => ({
  ...(await original<object>()),
  createAccount: async (tx: never, account: { email: string }) => {
    const { claimEmail } = await import('@/lib/users/email-claim')
    return (await claimEmail(tx, account.email))
      ? { id: 'created', emailVerificationSource: 'pending_local', ...account }
      : null
  },
}))
vi.mock('@/lib/database/prisma', () => {
  const client = {
    $executeRaw: async () => 0,
    user: {
      findFirst: async (query: { where: { email: { equals: string } } }) =>
        query.where.email.equals === OWNER ? { id: 'owner' } : null,
    },
    $transaction: (run: (tx: unknown) => unknown) => run(client),
  }
  return { prisma: client }
})

const OWNER = 'owner@example.test'
let clients = 0
function from(client: string, body: object = {}) {
  return new Request('https://flare.example/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-real-ip': client },
    body: JSON.stringify({ name: 'X', password: 'a-valid-password', ...body }),
  })
}
const signUp = (body: object, client = `198.51.100.${++clients}`) =>
  register(from(client, body))
/** What a password reset asks before it sends the owner a link. */
const ownerAsksForMail = () => limitEmailRequest(from('203.0.113.9'), OWNER)

beforeEach(() => {
  state.open = true
  state.counts.clear()
  clients = 0
})

it('keeps the mail allowance of an account whose address strangers sign up with', async () => {
  for (let attempt = 0; attempt < 6; attempt++) {
    const response = await signUp({ email: OWNER })
    expect(response.status).toBe(400)
    expect((await response.json()).error).toBe('User already exists')
  }
  await expect(ownerAsksForMail()).resolves.toBeUndefined()
})

it('keeps it when the invite does not work, and tells nothing about the address', async () => {
  state.open = false
  const answers = new Set<string>()
  for (const email of [OWNER, OWNER, 'nobody@example.test']) {
    const response = await signUp({ email, invite: 'made-up' })
    answers.add(`${response.status} ${await response.text()}`)
  }
  expect([...answers]).toEqual([expect.stringMatching(/^400 .*invite_invalid/)])
  await expect(ownerAsksForMail()).resolves.toBeUndefined()
})

it('still counts sign-ups that send a link, and every sign-up of one client', async () => {
  expect((await signUp({ email: 'new@example.test' })).status).toBe(200)
  const again = await signUp({ email: 'new@example.test' })
  expect(again.status).toBe(429)
  expect(again.headers.get('Retry-After')).toBe('60')
  const statuses = []
  for (let attempt = 0; attempt < 21; attempt++)
    statuses.push((await signUp({ email: OWNER }, '192.0.2.1')).status)
  expect(statuses).toEqual([...Array(20).fill(400), 429])
})
