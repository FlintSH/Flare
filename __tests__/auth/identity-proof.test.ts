import { describe, expect, it, vi } from 'vitest'

import type { SecurityStatus } from '@/components/auth/security-api'
import { checkIdentityProof } from '@/components/profile/security/identity-proof'

const status: SecurityStatus = {
  hasPassword: true,
  twoFactorEnabled: true,
  recoveryCodesRemaining: 5,
  passkeys: [],
  passkeysAvailable: true,
  canUseRecentPasskey: false,
  canUseRecentRecovery: false,
  canUseRecentPasskeyRecovery: false,
  canUseRecentSso: false,
  passkeyRequired: false,
  passkeyRecoveryCodesRemaining: 0,
}

describe('identity proof preflight', () => {
  it.each(['canUseRecentPasskey', 'canUseRecentRecovery'] as const)(
    'stops an optional-mode change after %s expires until newly required proof is supplied',
    async (method) => {
      const refresh = vi
        .fn()
        .mockResolvedValueOnce({
          data: { ...status, [method]: true },
          error: null,
        })
        .mockResolvedValue({ data: status, error: null })
      expect(await checkIdentityProof(refresh, {})).toBeNull()
      expect(await checkIdentityProof(refresh, {})).toMatch(/current password/)
      expect(
        await checkIdentityProof(refresh, {
          password: 'public-test-password',
        })
      ).toMatch(/authenticator or recovery code/)
      expect(
        await checkIdentityProof(refresh, {
          password: 'public-test-password',
          code: '123456',
        })
      ).toBeNull()
      expect(refresh).toHaveBeenCalledTimes(4)
    }
  )

  it('restores SSO confirmation after a provider sign-in expires', async () => {
    const refresh = vi
      .fn()
      .mockResolvedValueOnce({
        data: { ...status, hasPassword: false, canUseRecentSso: true },
        error: null,
      })
      .mockResolvedValue({
        data: { ...status, hasPassword: false },
        error: null,
      })
    expect(await checkIdentityProof(refresh, {})).toBeNull()
    expect(await checkIdentityProof(refresh, {})).toMatch(/SSO again/)
  })

  it('accepts only a password when optional-mode two-factor authentication is off', async () => {
    const refresh = vi.fn().mockResolvedValue({
      data: { ...status, twoFactorEnabled: false },
      error: null,
    })
    expect(
      await checkIdentityProof(refresh, { password: 'public-test-password' })
    ).toBeNull()
  })

  it('permits dedicated recovery to repair required-mode settings but requires an actual passkey to activate the mode', async () => {
    const refresh = vi.fn().mockResolvedValue({
      data: {
        ...status,
        passkeyRequired: true,
        canUseRecentPasskeyRecovery: true,
      },
      error: null,
    })
    expect(await checkIdentityProof(refresh, {})).toBeNull()
    expect(
      await checkIdentityProof(refresh, {}, { requirePasskey: true })
    ).toMatch(/Confirm with a passkey/)
  })

  it('fails closed when a refresh fails even if cached data claims proof remains fresh', async () => {
    const failure = new Error('Security status unavailable')
    const refresh = vi.fn().mockResolvedValue({
      data: { ...status, canUseRecentPasskey: true },
      error: failure,
    })
    await expect(checkIdentityProof(refresh, {})).rejects.toBe(failure)
  })

  const change = { passwordChange: true }

  it('keeps the existing current-password requirement even when the second factor is fresh', async () => {
    const refresh = vi.fn().mockResolvedValue({
      data: { ...status, canUseRecentRecovery: true },
      error: null,
    })
    expect(await checkIdentityProof(refresh, {}, change)).toMatch(
      /current password/
    )
    expect(await checkIdentityProof(refresh, {})).toBeNull()
  })

  it('does not offer a password, authenticator, or old recovery proof as a fallback when passkeys are required', async () => {
    const refresh = vi.fn().mockResolvedValue({
      data: {
        ...status,
        passkeyRequired: true,
        canUseRecentRecovery: true,
        canUseRecentSso: true,
      },
      error: null,
    })
    const proof = { password: 'public-test-password', code: '123456' }
    expect(await checkIdentityProof(refresh, proof, change)).toMatch(
      /Confirm with a passkey/
    )
    expect(await checkIdentityProof(refresh, proof)).toMatch(
      /Confirm with a passkey/
    )
  })

  it.each(['canUseRecentPasskey', 'canUseRecentPasskeyRecovery'] as const)(
    'restores passkey confirmation when required-mode %s expires before a mutation',
    async (method) => {
      const refresh = vi
        .fn()
        .mockResolvedValueOnce({
          data: { ...status, passkeyRequired: true, [method]: true },
          error: null,
        })
        .mockResolvedValueOnce({
          data: { ...status, passkeyRequired: true },
          error: null,
        })
      const proof = { password: 'public-test-password' }
      expect(await checkIdentityProof(refresh, proof, change)).toBeNull()
      expect(await checkIdentityProof(refresh, proof, change)).toMatch(
        /Confirm with a passkey/
      )
    }
  )

  it('accepts dedicated recovery proof for an SSO-only required-mode email change without password fallback', async () => {
    const refresh = vi.fn().mockResolvedValue({
      data: {
        ...status,
        passkeyRequired: true,
        hasPassword: false,
        canUseRecentPasskeyRecovery: true,
      },
      error: null,
    })
    expect(await checkIdentityProof(refresh, {})).toBeNull()
    expect(await checkIdentityProof(refresh, {}, change)).toMatch(
      /identity provider/
    )
  })
})
