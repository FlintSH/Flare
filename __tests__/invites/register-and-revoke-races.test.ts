import { beforeEach, describe, expect, it, vi } from 'vitest'

import { DEFAULT_CONFIG } from '@/lib/config'
import { DEFAULT_EMAIL_CONFIG } from '@/lib/email/schema'

const mocks = vi.hoisted(() => ({
  getConfig: vi.fn(),
  readConfig: vi.fn(),
  getEmailConfig: vi.fn(),
  lockRoleChanges: vi.fn(),
  createAccount: vi.fn(),
  hashAccountPassword: vi.fn(),
  recordAudit: vi.fn(),
  inviteFindUnique: vi.fn(),
  userFindFirst: vi.fn(),
}))

vi.mock('@/lib/security/rate-limit', () => ({
  rateLimit: async () => null,
  authLimiter: {},
}))
vi.mock('@/lib/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/config')>()),
  getConfig: mocks.getConfig,
  readConfig: mocks.readConfig,
}))
vi.mock('@/lib/email/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/email/config')>()),
  getEmailConfig: mocks.getEmailConfig,
}))
vi.mock('@/lib/database/locks', () => ({
  lockRoleChanges: mocks.lockRoleChanges,
}))
vi.mock('@/lib/users/create-account', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/users/create-account')>()),
  createAccount: mocks.createAccount,
}))
vi.mock('@/lib/users/credentials', () => ({
  hashAccountPassword: mocks.hashAccountPassword,
}))
vi.mock('@/lib/audit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit')>()),
  auditRequest: async (
    _req: Request,
    _meta: unknown,
    run: () => Promise<Response>
  ) => run(),
  recordAudit: mocks.recordAudit,
}))
vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    user: { findFirst: mocks.userFindFirst },
    $transaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> =>
      cb({
        invite: { findUnique: mocks.inviteFindUnique },
      }),
  },
}))

const { POST: register } = await import('@/app/api/auth/register/route')

function configWithRegistration(enabled: boolean) {
  const cfg = structuredClone(DEFAULT_CONFIG)
  cfg.settings.general.registrations.enabled = enabled
  return cfg
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.getEmailConfig.mockResolvedValue(DEFAULT_EMAIL_CONFIG)
  mocks.hashAccountPassword.mockResolvedValue('bcrypt-hash')
  // An account exists, so setup is done.
  mocks.userFindFirst.mockResolvedValue({ id: 'admin' })
})

describe('POST /api/auth/register before setup', () => {
  it.each([
    ['without an invite', {}],
    ['with an invite', { invite: 'invite-token' }],
  ])(
    'answers 404 with an empty body %s and creates nothing',
    async (_label, extra) => {
      // Registration is open in the defaults, but no account exists yet.
      mocks.userFindFirst.mockResolvedValue(null)
      mocks.getConfig.mockResolvedValue(configWithRegistration(true))

      const response = await register(
        new Request('https://flare.example/api/auth/register', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            email: 'first@example.test',
            name: 'First',
            password: 'a-valid-password',
            ...extra,
          }),
        })
      )

      expect(response.status).toBe(404)
      expect(await response.text()).toBe('')
      expect(mocks.hashAccountPassword).not.toHaveBeenCalled()
      expect(mocks.lockRoleChanges).not.toHaveBeenCalled()
      expect(mocks.inviteFindUnique).not.toHaveBeenCalled()
      expect(mocks.createAccount).not.toHaveBeenCalled()
    }
  )
})

describe('POST /api/auth/register TOCTOU protection', () => {
  it('returns 404 without creating an account if registrations close before lockRoleChanges', async () => {
    // Open when pre-check runs outside transaction, closed by the time lockRoleChanges is held.
    mocks.getConfig.mockResolvedValue(configWithRegistration(true))
    mocks.readConfig.mockResolvedValue(configWithRegistration(false))

    const response = await register(
      new Request('https://flare.example/api/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'late@example.test',
          name: 'Late Sign-up',
          password: 'a-valid-password',
        }),
      })
    )

    expect(response.status).toBe(404)
    expect(mocks.lockRoleChanges).toHaveBeenCalledOnce()
    expect(mocks.readConfig).toHaveBeenCalledOnce()
    expect(mocks.createAccount).not.toHaveBeenCalled()
  })
})
