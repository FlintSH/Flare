import { hash as bcryptHash } from 'bcryptjs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  hashPassword,
  isPasswordHash,
  needsPasswordRehash,
  verifyPassword,
} from '@/lib/security/password-hash'

const authMocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  updateMany: vi.fn(),
  lockSecurityUser: vi.fn(),
  securityLimit: vi.fn(),
  consumeSecondFactor: vi.fn(),
  recordFailedLogin: vi.fn(),
}))

vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    user: {
      findUnique: authMocks.findUnique,
      updateMany: authMocks.updateMany,
    },
    $transaction: async <T>(run: (tx: unknown) => Promise<T>) => run({}),
  },
}))
vi.mock('@/lib/auth/security/shared', () => ({
  SecurityError: class SecurityError extends Error {
    status: number
    constructor(message: string, status = 400) {
      super(message)
      this.status = status
    }
  },
  lockSecurityUser: authMocks.lockSecurityUser,
  securityLimit: authMocks.securityLimit,
}))
vi.mock('@/lib/auth/security/service', () => ({
  consumeSecondFactor: authMocks.consumeSecondFactor,
}))
vi.mock('@/lib/auth/sessions', () => ({
  BROWSER_SESSION_SECONDS: 60 * 60,
  createBrowserSession: vi.fn(),
  findBrowserSession: vi.fn(),
  loginMetadata: vi.fn(() => ({ ipAddress: null, userAgent: null })),
  recordFailedLogin: authMocks.recordFailedLogin,
  signOutBrowserSession: vi.fn(),
  validateBrowserSession: vi.fn(),
}))

describe('password hashing (Argon2id + legacy bcrypt compatibility)', () => {
  it('hashes new passwords in standard Argon2id PHC format and verifies cleanly', async () => {
    const first = await hashPassword('correct horse battery')
    const second = await hashPassword('correct horse battery')

    expect(first).toMatch(
      /^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{43}\$[A-Za-z0-9+/]{43}$/
    )
    expect(second).not.toBe(first)
    expect(isPasswordHash(first)).toBe(true)
    expect(needsPasswordRehash(first)).toBe(false)
    expect(await verifyPassword('correct horse battery', first)).toBe(true)
    expect(await verifyPassword('correct horse battery', second)).toBe(true)
    expect(await verifyPassword('wrong horse battery', first)).toBe(false)
  })

  it('supports UTF-8 and passwords longer than 72 bytes without truncation', async () => {
    const prefix = 'a'.repeat(72)
    const first = `${prefix}-alpha-🔑`
    const second = `${prefix}-beta-🔑`
    const stored = await hashPassword(first)

    expect(await verifyPassword(first, stored)).toBe(true)
    expect(await verifyPassword(second, stored)).toBe(false)
  })

  it('verifies legacy $2a$, $2b$, and $2y$ bcrypt hashes and flags them for rehash', async () => {
    const base = await bcryptHash('legacy-password-2026', 4)
    const variants = [
      base.replace(/^\$2[aby]\$/, '$2a$'),
      base.replace(/^\$2[aby]\$/, '$2b$'),
      base.replace(/^\$2[aby]\$/, '$2y$'),
    ]

    for (const legacyHash of variants) {
      expect(isPasswordHash(legacyHash)).toBe(true)
      expect(needsPasswordRehash(legacyHash)).toBe(true)
      expect(await verifyPassword('legacy-password-2026', legacyHash)).toBe(
        true
      )
      expect(await verifyPassword('wrong-password', legacyHash)).toBe(false)
    }
  })

  it('verifies weaker Argon2id PHC hashes and flags them for rehash', async () => {
    const { argon2Sync, randomBytes } = await import('node:crypto')
    const salt = randomBytes(16)
    const derived = argon2Sync('argon2id', {
      message: Buffer.from('weaker-params-pass', 'utf8'),
      nonce: salt,
      memory: 4096,
      passes: 1,
      parallelism: 1,
      tagLength: 32,
    })
    const weakerHash = `$argon2id$v=19$m=4096,t=1,p=1$${salt.toString('base64').replace(/=+$/, '')}$${derived.toString('base64').replace(/=+$/, '')}`

    expect(isPasswordHash(weakerHash)).toBe(true)
    expect(needsPasswordRehash(weakerHash)).toBe(true)
    expect(await verifyPassword('weaker-params-pass', weakerHash)).toBe(true)
    expect(await verifyPassword('wrong-pass', weakerHash)).toBe(false)
  })

  it.each([
    '',
    'plaintext-password',
    '$argon2id$',
    '$argon2id$v=18$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    '$argon2id$v=19$m=19456,t=2,p=1$invalid!base64$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    '$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    '$argon2i$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    '$2b$10$too-short',
    '$2x$10$' + 'a'.repeat(53),
    '$2b$99$' + 'a'.repeat(53),
  ])(
    'rejects malformed or unsupported hash %j cleanly without throwing',
    async (malformed) => {
      expect(isPasswordHash(malformed)).toBe(false)
      expect(needsPasswordRehash(malformed)).toBe(false)
      await expect(verifyPassword('anything', malformed)).resolves.toBe(false)
    }
  )
})

describe('credentials sign-in transparent rehash', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authMocks.securityLimit.mockResolvedValue(undefined)
    authMocks.consumeSecondFactor.mockResolvedValue(undefined)
    authMocks.recordFailedLogin.mockResolvedValue(undefined)
    authMocks.updateMany.mockResolvedValue({ count: 1 })
  })

  async function signIn(stored: string, password: string) {
    const user = {
      id: 'user-1',
      email: 'alex@example.test',
      name: 'Alex',
      password: stored,
      image: null,
      sessionVersion: 3,
      passkeyRequired: false,
      totpSecret: null,
    }
    authMocks.findUnique.mockResolvedValue(user)
    authMocks.lockSecurityUser.mockResolvedValue(user)

    const { authOptions } = await import('@/lib/auth')
    const provider = authOptions.providers[0] as unknown as {
      options: {
        authorize: (
          credentials: Record<string, string>,
          req: { headers: Record<string, string> }
        ) => Promise<{ id: string; sessionVersion: number } | null>
      }
    }
    return provider.options.authorize(
      { email: user.email, password },
      { headers: {} }
    )
  }

  it('upgrades a legacy bcrypt password to Argon2id on login without bumping sessionVersion', async () => {
    const legacyHash = await bcryptHash('my-legacy-password', 4)

    expect(await signIn(legacyHash, 'my-legacy-password')).toMatchObject({
      id: 'user-1',
      sessionVersion: 3,
    })
    expect(authMocks.updateMany).toHaveBeenCalledTimes(1)
    const updateArg = authMocks.updateMany.mock.calls[0][0]
    expect(updateArg.where).toEqual({
      id: 'user-1',
      password: legacyHash,
      sessionVersion: 3,
    })
    expect(Object.keys(updateArg.data)).toEqual(['password'])
    expect(updateArg.data.password).toMatch(
      /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/
    )
    expect(
      await verifyPassword('my-legacy-password', updateArg.data.password)
    ).toBe(true)
  })

  it('does not rehash an account already stored with current Argon2id parameters', async () => {
    const currentHash = await hashPassword('already-upgraded')

    expect(await signIn(currentHash, 'already-upgraded')).toMatchObject({
      id: 'user-1',
    })
    expect(authMocks.updateMany).not.toHaveBeenCalled()
  })

  it('still completes sign-in if the best-effort rehash update fails', async () => {
    const legacyHash = await bcryptHash('still-works', 4)
    authMocks.updateMany.mockRejectedValue(new Error('transient db failure'))

    expect(await signIn(legacyHash, 'still-works')).toMatchObject({
      id: 'user-1',
    })
    expect(authMocks.updateMany).toHaveBeenCalledTimes(1)
  })
})
