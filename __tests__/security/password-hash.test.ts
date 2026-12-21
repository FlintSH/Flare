import { hash as bcryptHash } from 'bcryptjs'
import { createRequire } from 'node:module'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  hashPassword,
  hashPasswordScrypt,
  isPasswordHash,
  needsPasswordRehash,
  verifyPassword,
} from '@/lib/security/password-hash'

import {
  EXPECTED_LEGACY_BCRYPT_RESULTS,
  LEGACY_BCRYPT,
  legacyBcryptResults,
} from '../fixtures/legacy-bcrypt'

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

const require = createRequire(import.meta.url)

describe('password hashing (Argon2id + legacy bcrypt compatibility)', () => {
  it('hashes new passwords in standard Argon2id PHC format and verifies cleanly', async () => {
    const first = await hashPassword('correct horse battery')
    const second = await hashPassword('correct horse battery')

    expect(first).toMatch(
      /^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/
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
    '$argon2id$v=19$m=999999999,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    '$argon2id$v=19$m=19456,t=0,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    '$argon2id$v=19$m=19456,t=2,p=1$AAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    '$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAA',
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

  it('interoperates with standalone scripts/hash-file-passwords.js', async () => {
    const script = require('../../scripts/hash-file-passwords.js') as {
      isPasswordHashed: (value: string) => boolean
      hashArgon2id: (plain: string) => Promise<string>
      verifyArgon2id: (plain: string, storedHash: string) => Promise<boolean>
    }

    const fromScript = await script.hashArgon2id('file-secret-2026')
    expect(script.isPasswordHashed(fromScript)).toBe(true)
    expect(isPasswordHash(fromScript)).toBe(true)
    expect(needsPasswordRehash(fromScript)).toBe(false)
    expect(await verifyPassword('file-secret-2026', fromScript)).toBe(true)
    expect(await script.verifyArgon2id('file-secret-2026', fromScript)).toBe(
      true
    )

    const legacyBcrypt = await bcryptHash('legacy-file-secret', 4)
    expect(script.isPasswordHashed(legacyBcrypt)).toBe(true)
    expect(script.isPasswordHashed('plain-text-password')).toBe(false)
  })

  it('uses Bun.password when available while guarding against malformed and DoS hashes', async () => {
    const bunHash = vi.fn(
      async () =>
        '$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
    )
    const bunVerify = vi.fn(async () => true)
    const globalObj = globalThis as { Bun?: unknown }
    const previousBun = globalObj.Bun
    globalObj.Bun = { password: { hash: bunHash, verify: bunVerify } }

    try {
      const hashed = await hashPassword('bun-secret')
      expect(bunHash).toHaveBeenCalledWith('bun-secret', {
        algorithm: 'argon2id',
        memoryCost: 19456,
        timeCost: 2,
      })
      expect(isPasswordHash(hashed)).toBe(true)
      expect(needsPasswordRehash(hashed)).toBe(false)
      expect(await verifyPassword('bun-secret', hashed)).toBe(true)
      expect(bunVerify).toHaveBeenCalledWith('bun-secret', hashed)

      const legacy = await bcryptHash('legacy-bun', 4)
      expect(await verifyPassword('legacy-bun', legacy)).toBe(true)
      expect(bunVerify).toHaveBeenCalledWith(
        new TextEncoder().encode('legacy-bun'),
        legacy
      )

      // Malformed / DoS PHC hashes must be rejected before calling Bun.password.verify.
      bunVerify.mockClear()
      expect(
        await verifyPassword(
          'anything',
          '$argon2id$v=19$m=999999999,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
        )
      ).toBe(false)
      expect(await verifyPassword('anything', 'plaintext')).toBe(false)
      expect(bunVerify).not.toHaveBeenCalled()

      // Errors thrown by Bun.password.verify must be converted to false.
      bunVerify.mockRejectedValueOnce(new Error('UnsupportedAlgorithm'))
      expect(await verifyPassword('bun-secret', hashed)).toBe(false)
    } finally {
      if (previousBun === undefined) {
        delete globalObj.Bun
      } else {
        globalObj.Bun = previousBun
      }
    }
  })

  it('gives Bun.password the bytes bcryptjs hashed, never more than 72', async () => {
    // Bun pre-hashes a password over 72 bytes with SHA-512 before bcrypt, so
    // passing the whole string would never match a hash bcryptjs wrote.
    const keys: unknown[] = []
    const bunVerify = vi.fn(async (key: unknown) => {
      keys.push(key)
      return true
    })
    const globalObj = globalThis as { Bun?: unknown }
    const previousBun = globalObj.Bun
    globalObj.Bun = { password: { hash: vi.fn(), verify: bunVerify } }
    // Alternating ASCII text and hex bytes: key('pw-', 'ed a0 80', '-pw').
    const key = (...parts: string[]) =>
      Uint8Array.from(
        parts.flatMap((part, index) =>
          index % 2
            ? [...Buffer.from(part.replaceAll(' ', ''), 'hex')]
            : [...Buffer.from(part, 'latin1')]
        )
      )
    const cases: Array<[password: string, key: Uint8Array]> = [
      [LEGACY_BCRYPT['100 bytes'].password, key('C'.repeat(72))],
      // 密 is e5 af 86 and 🔑 is f0 9f 94 91: the cut falls inside them.
      [
        LEGACY_BCRYPT['split 3-byte character'].password,
        key('x'.repeat(70), 'e5 af'),
      ],
      [
        LEGACY_BCRYPT['split 4-byte character'].password,
        key('y'.repeat(71), 'f0'),
      ],
      [LEGACY_BCRYPT['NUL inside'].password, key('nul\u0000inside-password')],
      // bcryptjs's own encoding of surrogates, not TextEncoder's U+FFFD.
      [
        LEGACY_BCRYPT['two low surrogates'].password,
        key('pw-', 'f4 90 80 80', '-pw'),
      ],
      [
        LEGACY_BCRYPT['unpaired high surrogate'].password,
        key('pw-', 'ed a0 80 f0 9f 94 91', '-pw'),
      ],
      // bcryptjs looped until it threw on this one, so no stored hash comes
      // from it; it still gets a key and an answer.
      ['a\uD800b-password', key('a', 'ed a0 80', 'b-password')],
    ]

    try {
      for (const [password] of cases) {
        expect(
          await verifyPassword(password, LEGACY_BCRYPT['100 bytes'].hash)
        ).toBe(true)
      }
      expect(keys).toEqual(cases.map(([, expected]) => expected))
    } finally {
      if (previousBun === undefined) {
        delete globalObj.Bun
      } else {
        globalObj.Bun = previousBun
      }
    }
  })

  it('keeps the Node.js fallback in line with bcryptjs for long and multibyte passwords', async () => {
    // password-hash-bun.test.ts expects the same answers from Bun.password.
    expect(await legacyBcryptResults()).toEqual(EXPECTED_LEGACY_BCRYPT_RESULTS)
  }, 30_000)
})

describe('credentials sign-in transparent rehash', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authMocks.securityLimit.mockResolvedValue(undefined)
    authMocks.consumeSecondFactor.mockResolvedValue(undefined)
    authMocks.recordFailedLogin.mockResolvedValue(undefined)
    authMocks.updateMany.mockResolvedValue({ count: 1 })
  })

  async function getCredentialsAuthorize() {
    const { authOptions } = await import('@/lib/auth')
    const provider = authOptions.providers[0] as unknown as {
      options: {
        authorize: (
          credentials: Record<string, string>,
          req: { headers: Record<string, string> }
        ) => Promise<{ id: string; sessionVersion: number } | null>
      }
    }
    return provider.options.authorize
  }

  it('upgrades a legacy bcrypt password to Argon2id on login without bumping sessionVersion', async () => {
    const legacyHash = await bcryptHash('my-legacy-password', 4)
    const userRow = {
      id: 'user-1',
      email: 'alex@example.test',
      name: 'Alex',
      password: legacyHash,
      image: null,
      sessionVersion: 3,
      passkeyRequired: false,
      totpSecret: null,
    }
    authMocks.findUnique.mockResolvedValue(userRow)
    authMocks.lockSecurityUser.mockResolvedValue(userRow)

    const authorize = await getCredentialsAuthorize()
    const result = await authorize(
      { email: 'alex@example.test', password: 'my-legacy-password' },
      { headers: {} }
    )

    expect(result).toMatchObject({ id: 'user-1', sessionVersion: 3 })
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

  it('upgrades a legacy bcrypt password over 72 bytes to Argon2id of the whole password', async () => {
    const { password, hash } = LEGACY_BCRYPT['121 bytes']
    const userRow = {
      id: 'user-4',
      email: 'noor@example.test',
      name: 'Noor',
      password: hash,
      image: null,
      sessionVersion: 1,
      passkeyRequired: false,
      totpSecret: null,
    }
    authMocks.findUnique.mockResolvedValue(userRow)
    authMocks.lockSecurityUser.mockResolvedValue(userRow)

    const authorize = await getCredentialsAuthorize()
    const result = await authorize(
      { email: 'noor@example.test', password },
      { headers: {} }
    )

    expect(result).toMatchObject({ id: 'user-4', sessionVersion: 1 })
    expect(authMocks.updateMany).toHaveBeenCalledTimes(1)
    const upgraded = authMocks.updateMany.mock.calls[0][0].data.password
    expect(upgraded).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/)
    expect(await verifyPassword(password, upgraded)).toBe(true)
    // bcrypt accepted any password with the same first 72 bytes; Argon2id
    // checks the whole password.
    expect(await verifyPassword(`${password}-and-more`, hash)).toBe(true)
    expect(await verifyPassword(`${password}-and-more`, upgraded)).toBe(false)
  })

  it('hashes and verifies Node 22 scrypt fallback hashes and marks them for upgrade on Node 24', async () => {
    const scryptHash = await hashPasswordScrypt('node22-fallback-pass')
    expect(scryptHash).toMatch(/^\$scrypt\$ln=14,r=8,p=1\$/)
    expect(isPasswordHash(scryptHash)).toBe(true)
    expect(await verifyPassword('node22-fallback-pass', scryptHash)).toBe(true)
    expect(await verifyPassword('wrong-pass', scryptHash)).toBe(false)
    expect(needsPasswordRehash(scryptHash)).toBe(true)
  })

  it('does not rehash an account already stored with current Argon2id parameters', async () => {
    const currentHash = await hashPassword('already-upgraded')
    const userRow = {
      id: 'user-2',
      email: 'mira@example.test',
      name: 'Mira',
      password: currentHash,
      image: null,
      sessionVersion: 1,
      passkeyRequired: false,
      totpSecret: null,
    }
    authMocks.findUnique.mockResolvedValue(userRow)
    authMocks.lockSecurityUser.mockResolvedValue(userRow)

    const authorize = await getCredentialsAuthorize()
    const result = await authorize(
      { email: 'mira@example.test', password: 'already-upgraded' },
      { headers: {} }
    )

    expect(result).toMatchObject({ id: 'user-2', sessionVersion: 1 })
    expect(authMocks.updateMany).not.toHaveBeenCalled()
  })

  it('still completes sign-in if the best-effort rehash update fails', async () => {
    const legacyHash = await bcryptHash('still-works', 4)
    const userRow = {
      id: 'user-3',
      email: 'sam@example.test',
      name: 'Sam',
      password: legacyHash,
      image: null,
      sessionVersion: 2,
      passkeyRequired: false,
      totpSecret: null,
    }
    authMocks.findUnique.mockResolvedValue(userRow)
    authMocks.lockSecurityUser.mockResolvedValue(userRow)
    authMocks.updateMany.mockRejectedValue(new Error('transient db failure'))

    const authorize = await getCredentialsAuthorize()
    const result = await authorize(
      { email: 'sam@example.test', password: 'still-works' },
      { headers: {} }
    )

    expect(result).toMatchObject({ id: 'user-3', sessionVersion: 2 })
  })
})
