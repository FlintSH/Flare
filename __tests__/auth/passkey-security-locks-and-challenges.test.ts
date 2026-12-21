import { beforeEach, describe, expect, it, vi } from 'vitest'

import { securityHash } from '@/lib/auth/security/crypto'
import type { Session } from '@/lib/auth/server'

const mocks = vi.hoisted(() => ({
  lockSettingsShared: vi.fn(),
  lockSecurityUser: vi.fn(),
  assertFreshIdentity: vi.fn(),
  assertSessionVersion: vi.fn(),
  assertRecentPasskeyProof: vi.fn(),
  revokeSecuritySessions: vi.fn(),
  hasFallbackSignIn: vi.fn(),
  verifyRegistrationResponse: vi.fn(),
  verifyAuthenticationResponse: vi.fn(),
  relyingParty: vi.fn(),
  passkeyCount: vi.fn(),
  passkeyFindFirst: vi.fn(),
  passkeyFindUnique: vi.fn(),
  passkeyCreate: vi.fn(),
  passkeyUpdate: vi.fn(),
  passkeyDelete: vi.fn(),
  userUpdate: vi.fn(),
  passkeyRecoveryCodeDeleteMany: vi.fn(),
  passkeyRecoveryCodeCreateMany: vi.fn(),
}))

type StoredChallenge = {
  id: string
  purpose: string
  challenge: string
  userId: string | null
  sessionVersion: number | null
  payload: unknown
  expiresAt: Date
}

let committedChallenges: Map<string, StoredChallenge>
let txCount = 0

vi.mock('@/lib/database/locks', () => ({
  lockSettingsShared: mocks.lockSettingsShared,
  lockUserRow: vi.fn(),
}))

vi.mock('@/lib/auth/security/shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/security/shared')>()),
  lockSecurityUser: mocks.lockSecurityUser,
  relyingParty: mocks.relyingParty,
}))

vi.mock('@/lib/auth/security/fallback', () => ({
  hasFallbackSignIn: mocks.hasFallbackSignIn,
}))

vi.mock('@simplewebauthn/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@simplewebauthn/server')>()),
  verifyRegistrationResponse: mocks.verifyRegistrationResponse,
  verifyAuthenticationResponse: mocks.verifyAuthenticationResponse,
}))

vi.mock('@/lib/auth/security/service', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/auth/security/service')>()
  return {
    ...actual,
    assertFreshIdentity: mocks.assertFreshIdentity,
    assertSessionVersion: mocks.assertSessionVersion,
    assertRecentPasskeyProof: mocks.assertRecentPasskeyProof,
    revokeSecuritySessions: mocks.revokeSecuritySessions,
  }
})

vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    $transaction: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => {
      txCount += 1
      // Transactional snapshot of authChallenge table: commits only if cb resolves.
      const draftChallenges = new Map(committedChallenges)
      const tx = {
        authChallenge: {
          findMany: async ({
            where,
          }: {
            where: { id: string; purpose: string; expiresAt: { gt: Date } }
          }) => {
            const row = draftChallenges.get(where.id)
            if (
              row &&
              row.purpose === where.purpose &&
              row.expiresAt > where.expiresAt.gt
            ) {
              return [row]
            }
            return []
          },
          deleteMany: async ({
            where,
          }: {
            where: { id: string; purpose: string; expiresAt: { gt: Date } }
          }) => {
            const row = draftChallenges.get(where.id)
            if (
              row &&
              row.purpose === where.purpose &&
              row.expiresAt > where.expiresAt.gt
            ) {
              draftChallenges.delete(where.id)
              return { count: 1 }
            }
            return { count: 0 }
          },
        },
        passkey: {
          count: mocks.passkeyCount,
          findFirst: mocks.passkeyFindFirst,
          findUnique: mocks.passkeyFindUnique,
          create: mocks.passkeyCreate,
          update: mocks.passkeyUpdate,
          delete: mocks.passkeyDelete,
        },
        user: {
          update: mocks.userUpdate,
        },
        passkeyRecoveryCode: {
          deleteMany: mocks.passkeyRecoveryCodeDeleteMany,
          createMany: mocks.passkeyRecoveryCodeCreateMany,
        },
      }
      const result = await cb(tx)
      committedChallenges = draftChallenges
      return result
    },
  },
}))

const { authenticatePasskey, changePasskey, registerPasskey } =
  await import('@/lib/auth/security/passkeys')
const { setPasskeyRequired } =
  await import('@/lib/auth/security/required-passkeys')

const ownerSession: Session = {
  expires: new Date(Date.now() + 3_600_000).toISOString(),
  user: {
    id: 'user-1',
    name: 'Alex',
    email: 'alex@example.test',
    image: null,
    roles: [],
    permissions: [],
    sessionVersion: 1,
    authMethod: 'passkey',
    authTime: Date.now(),
  },
}

const baseUser = {
  id: 'user-1',
  email: 'alex@example.test',
  password: null,
  oidcSubject: 'https://idp.example|sub-1',
  totpSecret: null,
  passkeyRequired: false,
  sessionVersion: 1,
}

beforeEach(() => {
  vi.resetAllMocks()
  committedChallenges = new Map()
  txCount = 0
  mocks.relyingParty.mockReturnValue({
    rpID: 'flare.example',
    origin: 'https://flare.example',
    rpName: 'Flare',
  })
  mocks.lockSecurityUser.mockResolvedValue({ ...baseUser })
  mocks.hasFallbackSignIn.mockResolvedValue(true)
  mocks.passkeyCount.mockResolvedValue(1)
  mocks.passkeyFindFirst.mockResolvedValue({
    id: 'pk-1',
    userId: 'user-1',
    name: 'Laptop',
  })
})

describe('passkey fallback lock ordering (changePasskey & setPasskeyRequired)', () => {
  it('acquires lockSettingsShared before lockSecurityUser when removing a passkey', async () => {
    await changePasskey(ownerSession, 'pk-1', {})

    expect(mocks.lockSettingsShared).toHaveBeenCalledOnce()
    expect(mocks.lockSecurityUser).toHaveBeenCalledOnce()
    expect(mocks.lockSettingsShared.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.lockSecurityUser.mock.invocationCallOrder[0]
    )
    expect(mocks.passkeyDelete).toHaveBeenCalledWith({ where: { id: 'pk-1' } })
  })

  it('refuses last-passkey deletion when OIDC was disabled before lockSettingsShared', async () => {
    mocks.hasFallbackSignIn.mockResolvedValue(false)

    await expect(changePasskey(ownerSession, 'pk-1', {})).rejects.toThrow(
      'Keep a passkey'
    )
    expect(mocks.lockSettingsShared).toHaveBeenCalledOnce()
    expect(mocks.passkeyDelete).not.toHaveBeenCalled()
  })

  it('skips lockSettingsShared when only renaming a passkey', async () => {
    await changePasskey(ownerSession, 'pk-1', {}, 'Work laptop')

    expect(mocks.lockSettingsShared).not.toHaveBeenCalled()
    expect(mocks.passkeyUpdate).toHaveBeenCalledWith({
      where: { id: 'pk-1' },
      data: { name: 'Work laptop' },
    })
  })

  it('acquires lockSettingsShared before lockSecurityUser when disabling required passkeys', async () => {
    mocks.lockSecurityUser.mockResolvedValue({
      ...baseUser,
      passkeyRequired: true,
    })

    await setPasskeyRequired(ownerSession, false)

    expect(mocks.lockSettingsShared).toHaveBeenCalledOnce()
    expect(mocks.lockSecurityUser).toHaveBeenCalledOnce()
    expect(mocks.lockSettingsShared.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.lockSecurityUser.mock.invocationCallOrder[0]
    )
    expect(mocks.userUpdate).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: { passkeyRequired: false },
    })
  })

  it('skips lockSettingsShared when enabling required passkeys', async () => {
    await setPasskeyRequired(ownerSession, true)

    expect(mocks.lockSettingsShared).not.toHaveBeenCalled()
    expect(mocks.userUpdate).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: { passkeyRequired: true },
    })
  })
})

describe('single-use passkey challenge consumption on verification failure', () => {
  it('preserves login challenge on wrong browser binding, but burns it permanently once binding matches', async () => {
    const binding = 'owner-browser-binding-token'
    committedChallenges.set('login-challenge-1', {
      id: 'login-challenge-1',
      purpose: 'passkey_login',
      challenge: 'webauthn-challenge',
      userId: null,
      sessionVersion: null,
      payload: { binding: securityHash(binding) },
      expiresAt: new Date(Date.now() + 300_000),
    })

    // Wrong browser rolls back Tx 1 without burning the owner's challenge.
    await expect(
      authenticatePasskey(
        'login-challenge-1',
        { id: 'unknown', response: {} } as never,
        'attacker-binding'
      )
    ).rejects.toThrow('another browser')
    expect(committedChallenges.has('login-challenge-1')).toBe(true)

    // Matching browser commits Tx 1 (burns challenge) even when Tx 2 fails lookup/verification.
    mocks.passkeyFindUnique.mockResolvedValue(null)
    await expect(
      authenticatePasskey(
        'login-challenge-1',
        { id: 'missing-key', response: {} } as never,
        binding
      )
    ).rejects.toThrow('Unable to sign in with this passkey.')
    expect(committedChallenges.has('login-challenge-1')).toBe(false)
    expect(txCount).toBe(3)

    // Replaying the same challengeId from the same browser immediately fails as used.
    await expect(
      authenticatePasskey(
        'login-challenge-1',
        { id: 'missing-key', response: {} } as never,
        binding
      )
    ).rejects.toThrow('expired or was already used')
  })

  it('preserves registration challenge on wrong user, but burns it permanently when WebAuthn verification fails', async () => {
    committedChallenges.set('reg-challenge-1', {
      id: 'reg-challenge-1',
      purpose: 'passkey_registration',
      challenge: 'reg-webauthn-challenge',
      userId: 'user-1',
      sessionVersion: 1,
      payload: { name: 'Laptop' },
      expiresAt: new Date(Date.now() + 300_000),
    })

    // Another user trying to steal user-1's challenge rolls back without burning it.
    mocks.lockSecurityUser.mockResolvedValueOnce({
      ...baseUser,
      id: 'other-user',
    })
    await expect(
      registerPasskey(
        { ...ownerSession, user: { ...ownerSession.user, id: 'other-user' } },
        'reg-challenge-1',
        {} as never
      )
    ).rejects.toThrow('Account security changed')
    expect(committedChallenges.has('reg-challenge-1')).toBe(true)

    // Owner submits invalid WebAuthn response: challenge is already burned after Tx 1.
    mocks.verifyRegistrationResponse.mockRejectedValueOnce(
      new Error('bad attestation')
    )
    await expect(
      registerPasskey(ownerSession, 'reg-challenge-1', {} as never)
    ).rejects.toThrow('Unable to complete this security request')
    expect(committedChallenges.has('reg-challenge-1')).toBe(false)

    // Replaying the same registration challenge fails immediately as used.
    await expect(
      registerPasskey(ownerSession, 'reg-challenge-1', {} as never)
    ).rejects.toThrow('expired or was already used')
  })
})
