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
  requireActorPermission: vi.fn(),
  getUserAccess: vi.fn(),
  inviteFindUnique: vi.fn(),
  inviteFindUniqueOrThrow: vi.fn(),
  inviteUpdate: vi.fn(),
  queryRaw: vi.fn(),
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
vi.mock('@/lib/permissions/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/permissions/server')>()),
  requireActorPermission: mocks.requireActorPermission,
  getUserAccess: mocks.getUserAccess,
}))
vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    user: { findFirst: mocks.userFindFirst },
    $transaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> =>
      cb({
        $queryRaw: mocks.queryRaw,
        invite: {
          findUnique: mocks.inviteFindUnique,
          findUniqueOrThrow: mocks.inviteFindUniqueOrThrow,
          update: mocks.inviteUpdate,
        },
      }),
  },
}))

const { POST: register } = await import('@/app/api/auth/register/route')
const { revokeInvite } = await import('@/lib/invites/service')

function configWithRegistration(enabled: boolean) {
  const cfg = structuredClone(DEFAULT_CONFIG)
  cfg.settings.general.registrations.enabled = enabled
  return cfg
}

function inviteRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'inv-1',
    note: 'Friend',
    maxUses: 1,
    uses: 0,
    expiresAt: new Date(Date.now() + 86_400_000),
    revokedAt: null,
    createdAt: new Date('2026-01-01'),
    creatorId: 'admin',
    token: 'encrypted',
    creator: { id: 'admin', name: 'Admin' },
    roles: [],
    members: [],
    _count: { members: 0 },
    ...overrides,
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.getEmailConfig.mockResolvedValue(DEFAULT_EMAIL_CONFIG)
  mocks.hashAccountPassword.mockResolvedValue('bcrypt-hash')
  mocks.getUserAccess.mockResolvedValue({
    roles: [],
    permissions: ['administrator'],
  })
  mocks.requireActorPermission.mockResolvedValue({
    roles: [],
    permissions: ['administrator'],
  })
  mocks.queryRaw.mockResolvedValue([{ id: 'inv-1' }])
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

describe('revokeInvite terminal status preservation', () => {
  it('does not overwrite an already-used invite with revokedAt', async () => {
    const used = inviteRow({ maxUses: 1, uses: 1, revokedAt: null })
    mocks.inviteFindUnique.mockResolvedValue({
      creatorId: used.creatorId,
      revokedAt: used.revokedAt,
      expiresAt: used.expiresAt,
      maxUses: used.maxUses,
      uses: used.uses,
    })
    mocks.inviteFindUniqueOrThrow.mockResolvedValue(used)

    const view = await revokeInvite('admin', 'inv-1')

    expect(view.status).toBe('used')
    expect(view.revokedAt).toBeNull()
    expect(mocks.inviteUpdate).not.toHaveBeenCalled()
  })

  it('does not overwrite an already-expired invite with revokedAt', async () => {
    const expired = inviteRow({
      expiresAt: new Date(Date.now() - 60_000),
      revokedAt: null,
    })
    mocks.inviteFindUnique.mockResolvedValue({
      creatorId: expired.creatorId,
      revokedAt: expired.revokedAt,
      expiresAt: expired.expiresAt,
      maxUses: expired.maxUses,
      uses: expired.uses,
    })
    mocks.inviteFindUniqueOrThrow.mockResolvedValue(expired)

    const view = await revokeInvite('admin', 'inv-1')

    expect(view.status).toBe('expired')
    expect(view.revokedAt).toBeNull()
    expect(mocks.inviteUpdate).not.toHaveBeenCalled()
  })

  it('still revokes an active (or paused) invite normally', async () => {
    const active = inviteRow({ revokedAt: null })
    const revoked = inviteRow({ revokedAt: new Date() })
    mocks.inviteFindUnique.mockResolvedValue({
      creatorId: active.creatorId,
      revokedAt: active.revokedAt,
      expiresAt: active.expiresAt,
      maxUses: active.maxUses,
      uses: active.uses,
    })
    mocks.inviteUpdate.mockResolvedValue(revoked)

    const view = await revokeInvite('admin', 'inv-1')

    expect(view.status).toBe('revoked')
    expect(mocks.inviteUpdate).toHaveBeenCalledOnce()
  })
})
