import { POST as register } from '@/app/api/auth/register/route'
import { beforeEach, expect, it, vi } from 'vitest'

import { DEFAULT_CONFIG } from '@/lib/config'
import { DEFAULT_EMAIL_CONFIG } from '@/lib/email/schema'

const createAccount = vi.hoisted(() => vi.fn())
vi.mock('@/lib/security/rate-limit', () => ({
  rateLimit: async () => null,
  authLimiter: {},
}))
vi.mock('@/lib/config', async (original) => ({
  ...(await original<object>()),
  getConfig: async () => DEFAULT_CONFIG,
  readConfig: async () => DEFAULT_CONFIG,
}))
vi.mock('@/lib/email/config', () => ({
  getEmailConfig: async () => DEFAULT_EMAIL_CONFIG,
}))
vi.mock('@/lib/setup/status', () => ({ isSetupComplete: async () => true }))
vi.mock('@/lib/database/locks', () => ({ lockRoleChanges: async () => {} }))
vi.mock('@/lib/security/password-hash', () => ({
  hashPassword: async () => 'bcrypt-hash',
}))
vi.mock('@/lib/users/create-account', async (original) => ({
  ...(await original<object>()),
  createAccount,
}))
vi.mock('@/lib/database/prisma', () => ({
  prisma: { $transaction: (run: (tx: unknown) => unknown) => run({}) },
}))

function signUp(body: object) {
  return register(
    new Request('https://flare.example/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'person@example.test',
        name: 'Person',
        password: 'a-valid-password',
        ...body,
      }),
    })
  )
}

beforeEach(() => {
  createAccount.mockReset().mockImplementation(async (_tx, account) => ({
    id: 'created',
    emailVerificationSource: null,
    ...account,
  }))
})

// PostgreSQL stores neither a null byte nor half a surrogate pair, and its
// index of addresses takes no value above 8 KB.
it.each([
  ['a null byte in the name', { name: 'Per\0son' }],
  ['half a surrogate pair in the name', { name: 'Person \ud800' }],
  ['a name of several lines', { name: 'Person,\n\nYour account is locked' }],
  ['a line separator in the name', { name: 'Person\u2028Your account' }],
  ['a very long name', { name: 'x'.repeat(101) }],
  ['a very long address', { email: `${'x'.repeat(250)}@example.test` }],
])('refuses %s before creating an account', async (_label, body) => {
  const response = await signUp(body)
  expect(response.status).toBe(400)
  expect((await response.json()).error).toEqual(expect.any(String))
  expect(createAccount).not.toHaveBeenCalled()
})

it.each(['X', 'Zoë Ángström', '山田 太郎', '👩‍🚀 Ada', 'x'.repeat(100)])(
  'accepts the name %s as typed',
  async (name) => {
    const response = await signUp({ name })
    expect(response.status).toBe(200)
    expect((await response.json()).user.name).toBe(name)
  }
)
