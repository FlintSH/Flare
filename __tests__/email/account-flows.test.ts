import type { User } from '@prisma/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { Session } from '@/lib/auth/server'
import {
  confirmEmailToken,
  enrollEmail,
  resendVerification,
} from '@/lib/email/account'
import { EmailRateLimitError } from '@/lib/email/rate-limit'
import { DEFAULT_EMAIL_CONFIG, type EmailConfig } from '@/lib/email/schema'

const mocks = vi.hoisted(() => {
  const tx = {
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(),
    user: { findUnique: vi.fn(), update: vi.fn() },
    emailToken: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      updateMany: vi.fn(),
      create: vi.fn(),
    },
    emailRateLimit: { findUnique: vi.fn(), upsert: vi.fn() },
    mailOutbox: { create: vi.fn() },
  }
  return {
    tx,
    prisma: {
      $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) =>
        fn(tx)
      ),
    },
    getEmailConfigForUpdate: vi.fn(),
    assertFreshIdentity: vi.fn(),
    consumeEmailToken: vi.fn(),
  }
})

vi.mock('@/lib/database/prisma', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/email/config', () => ({
  getEmailConfigForUpdate: mocks.getEmailConfigForUpdate,
}))
vi.mock('@/lib/auth/security/service', () => ({
  assertFreshIdentity: mocks.assertFreshIdentity,
}))
vi.mock('@/lib/email/tokens', async (original) => ({
  ...(await original<typeof import('@/lib/email/tokens')>()),
  consumeEmailToken: mocks.consumeEmailToken,
}))

function baseConfig(overrides: Partial<EmailConfig> = {}): EmailConfig {
  return {
    ...structuredClone(DEFAULT_EMAIL_CONFIG),
    enabled: true,
    publicUrl: 'https://flare.test',
    ...overrides,
  }
}

function baseUser(overrides: Partial<User> = {}): User {
  return {
    id: 'user-1',
    name: 'User',
    email: 'user@example.com',
    password: 'hashed-password',
    role: 'USER',
    roleId: null,
    urlId: 'u1',
    vanityId: null,
    uploadToken: 'tok',
    sessionVersion: 1,
    emailVerified: null,
    emailVerifiedFor: null,
    emailVerificationSource: 'pending_local',
    emailExempt: false,
    pendingEmail: null,
    pendingEmailOldConfirmed: false,
    oidcSubject: null,
    passkeyRequired: false,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  } as User
}

const session = { user: { id: 'user-1' }, expires: '' } as Session

beforeEach(() => {
  vi.resetAllMocks()
  mocks.prisma.$transaction.mockImplementation(async (fn) => fn(mocks.tx))
  mocks.assertFreshIdentity.mockResolvedValue(undefined)
  mocks.tx.$queryRaw.mockResolvedValue([{ id: 'user-1' }])
  mocks.tx.$executeRaw.mockResolvedValue(1)
})

describe('email account transaction invariants', () => {
  it('enrollEmail reads fresh config via getEmailConfigForUpdate and refuses when disabled concurrently', async () => {
    const staleEnabled = baseConfig({ enabled: true })
    const freshDisabled = baseConfig({ enabled: false })
    mocks.getEmailConfigForUpdate.mockResolvedValue(freshDisabled)
    mocks.tx.user.findUnique.mockResolvedValue(baseUser())

    await expect(
      enrollEmail(
        { user: baseUser(), session, config: staleEnabled },
        'secret-password'
      )
    ).rejects.toThrow('Email is disabled.')

    expect(mocks.getEmailConfigForUpdate).toHaveBeenCalledWith(mocks.tx)
    expect(mocks.tx.user.update).not.toHaveBeenCalled()
    expect(mocks.tx.mailOutbox.create).not.toHaveBeenCalled()
  })

  it('resendVerification reads fresh config via getEmailConfigForUpdate and refuses when disabled concurrently', async () => {
    const staleEnabled = baseConfig({ enabled: true })
    const freshDisabled = baseConfig({ enabled: false })
    mocks.getEmailConfigForUpdate.mockResolvedValue(freshDisabled)
    mocks.tx.user.findUnique.mockResolvedValue(baseUser())

    await expect(
      resendVerification({ user: baseUser(), session, config: staleEnabled })
    ).rejects.toThrow('Email is disabled.')

    expect(mocks.getEmailConfigForUpdate).toHaveBeenCalledWith(mocks.tx)
    expect(mocks.tx.mailOutbox.create).not.toHaveBeenCalled()
  })

  it('confirmEmailToken guards null user.email when requireOldEmail is enabled', async () => {
    const config = baseConfig({
      changes: { enabled: true, requireOldEmail: true },
    })
    mocks.getEmailConfigForUpdate.mockResolvedValue(config)
    mocks.consumeEmailToken.mockResolvedValue({
      id: 'tok-1',
      userId: 'user-1',
      email: 'new@example.com',
      purpose: 'change',
      createdAt: new Date('2026-01-02T00:00:00.000Z'),
    })
    mocks.tx.user.findUnique.mockResolvedValue(
      baseUser({
        email: null,
        pendingEmail: 'new@example.com',
        pendingEmailOldConfirmed: false,
      })
    )

    await expect(confirmEmailToken('valid-token', config)).rejects.toThrow(
      'This email change requires approval from your current address'
    )
    // Must not call findFirst with a null email filter.
    expect(mocks.tx.emailToken.findFirst).not.toHaveBeenCalled()
  })

  it('EmailRateLimitError exposes retryAfter without constructor parameter properties', () => {
    const err = new EmailRateLimitError(42)
    expect(err.retryAfter).toBe(42)
    expect(err.status).toBe(429)
    expect(err.headers).toEqual({ 'Retry-After': '42' })
  })
})
