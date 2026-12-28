import type { User } from '@prisma/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { signInCteSql } from '@/lib/auth/account'
import { assertFreshIdentity } from '@/lib/auth/security/service'
import type { Session } from '@/lib/auth/server'

const verifyPasswordMock = vi.fn()

vi.mock('@/lib/security/password-hash', () => ({
  verifyPassword: (...args: unknown[]) => verifyPasswordMock(...args),
}))

function fakeUser(overrides: Partial<User> = {}): User {
  return {
    id: 'user-1',
    name: 'Alice',
    email: 'alice@example.com',
    password: 'hashed-password',
    sessionVersion: 3,
    passkeyRequired: false,
    oidcSubject: null,
    totpSecret: null,
    totpLastCounter: null,
    ...overrides,
  } as User
}

function fakeSession(overrides: Partial<Session['user']> = {}): Session {
  return {
    user: {
      id: 'user-1',
      name: 'Alice',
      email: 'alice@example.com',
      sessionVersion: 3,
      authMethod: 'credentials',
      authTime: Date.now(),
      ...overrides,
    },
  } as Session
}

describe('signInCteSql', () => {
  it('checks both User.sessionVersion and BrowserSession.sessionVersion before running dependent CTEs', () => {
    const sql = signInCteSql('$1', '$5', '$6')
    expect(sql).toContain('u."id" = $1')
    expect(sql).toContain('u."sessionVersion" = $6')
    expect(sql).toContain('s."id" = $5')
    expect(sql).toContain('s."sessionVersion" = $6')
    expect(sql).toContain('s."revokedAt" IS NULL')
  })
})

describe('assertFreshIdentity per-session password proof memoization', () => {
  beforeEach(() => {
    verifyPasswordMock.mockReset()
  })

  it('verifies a password only once per session object for the same user state and password', async () => {
    verifyPasswordMock.mockResolvedValue(true)
    const user = fakeUser()
    const session = fakeSession()

    await assertFreshIdentity(user, { password: 'correct-horse' }, session, {
      secondFactor: false,
    })
    await assertFreshIdentity(user, { password: 'correct-horse' }, session, {
      secondFactor: false,
    })

    expect(verifyPasswordMock).toHaveBeenCalledTimes(1)
  })

  it('re-verifies on a different session, different password, or changed password hash', async () => {
    verifyPasswordMock.mockResolvedValue(true)
    const user = fakeUser()
    const sessionA = fakeSession()
    const sessionB = fakeSession()

    await assertFreshIdentity(user, { password: 'secret-1' }, sessionA, {
      secondFactor: false,
    })
    await assertFreshIdentity(user, { password: 'secret-1' }, sessionB, {
      secondFactor: false,
    })
    await assertFreshIdentity(
      fakeUser({ password: 'new-hash' }),
      { password: 'secret-1' },
      sessionA,
      { secondFactor: false }
    )

    expect(verifyPasswordMock).toHaveBeenCalledTimes(3)
  })

  it('still rejects a wrong password even after a valid check on the same session', async () => {
    verifyPasswordMock.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    const user = fakeUser()
    const session = fakeSession()

    await assertFreshIdentity(user, { password: 'right' }, session, {
      secondFactor: false,
    })
    await expect(
      assertFreshIdentity(user, { password: 'wrong' }, session, {
        secondFactor: false,
      })
    ).rejects.toThrow('Confirm your current password to continue.')
    expect(verifyPasswordMock).toHaveBeenCalledTimes(2)
  })
})
