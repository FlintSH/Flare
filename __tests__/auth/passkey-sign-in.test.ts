import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { signInWithPasskey } from '@/components/auth/passkey-sign-in'

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  authenticate: vi.fn(),
  signInWith: vi.fn(),
}))

vi.mock('@simplewebauthn/browser', () => ({
  startAuthentication: mocks.authenticate,
}))
vi.mock('@/lib/auth/client', () => ({ signInWith: mocks.signInWith }))

describe('browser passkey confirmation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('fetch', mocks.fetch)
    mocks.fetch.mockImplementation(async () =>
      Response.json({
        options: { challenge: 'public-test-challenge' },
        challengeId: 'public-test-id',
      })
    )
    mocks.authenticate.mockResolvedValue({ id: 'public-test-credential' })
    mocks.signInWith.mockResolvedValue({ ok: true, error: null })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('binds in-place confirmation to the account currently being edited, without navigating', async () => {
    await signInWithPasskey('current-account-id')
    expect(mocks.signInWith).toHaveBeenCalledWith(
      'passkey',
      expect.objectContaining({
        expectedUserId: 'current-account-id',
        challengeId: 'public-test-id',
        response: JSON.stringify({ id: 'public-test-credential' }),
      })
    )
  })

  it('keeps account discovery available for normal passkey sign-in', async () => {
    await signInWithPasskey()
    expect(mocks.signInWith.mock.calls[0][1]).not.toHaveProperty(
      'expectedUserId'
    )
  })

  it('requests the challenge with a POST, the only method its route takes', async () => {
    await signInWithPasskey()
    expect(mocks.fetch).toHaveBeenCalledWith(
      '/api/auth/passkeys/options',
      expect.objectContaining({ method: 'POST' })
    )
  })

  it('does not treat a rejected account confirmation as a success', async () => {
    mocks.signInWith.mockResolvedValue({
      ok: false,
      error: 'CredentialsSignin',
    })
    await expect(signInWithPasskey('current-account-id')).rejects.toThrow(
      /passkey registered to the account you are editing/
    )
  })

  it('tells a throttled sign-in how long to wait', async () => {
    mocks.signInWith.mockResolvedValue({ ok: false, error: 'TooManyAttempts' })
    await expect(signInWithPasskey()).rejects.toThrow(
      'Too many sign-in attempts. Wait 15 minutes before trying again.'
    )
  })

  it('does not submit credentials after the device ceremony is canceled', async () => {
    const canceled = new Error('Canceled')
    canceled.name = 'NotAllowedError'
    mocks.authenticate.mockRejectedValue(canceled)
    await expect(signInWithPasskey('current-account-id')).rejects.toBe(canceled)
    expect(mocks.signInWith).not.toHaveBeenCalled()
  })

  it('stops before the device ceremony when challenge creation fails', async () => {
    mocks.fetch.mockRejectedValue(new Error('Challenge unavailable'))
    await expect(signInWithPasskey()).rejects.toThrow('Challenge unavailable')
    expect(mocks.authenticate).not.toHaveBeenCalled()
    expect(mocks.signInWith).not.toHaveBeenCalled()
  })
})
