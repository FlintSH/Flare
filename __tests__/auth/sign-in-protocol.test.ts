import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  isPasskeyRecoveryCode,
  isRecoveryCodeInput,
  newPasskeyRecoveryCodes,
  newRecoveryCodes,
  normalizeRecoveryCode,
} from '@/lib/auth/security/crypto'
import { readPasskeyChallengeCookie } from '@/lib/auth/security/passkeys'
import { isLocalSignIn } from '@/lib/auth/sign-in'

afterEach(() => vi.unstubAllEnvs())

it('opens the local form while SSO is enforced only for ?local=1', () => {
  expect(isLocalSignIn({ local: '1' })).toBe(true)
  for (const local of [undefined, '', 'true'])
    expect(isLocalSignIn({ local })).toBe(false)
})

describe('code formats', () => {
  it('recognizes each kind of recovery code as it is generated and typed', () => {
    const [code] = newRecoveryCodes()
    expect(isRecoveryCodeInput(code)).toBe(true)
    expect(isRecoveryCodeInput(code.toUpperCase().replaceAll('-', ' '))).toBe(
      true
    )
    expect(isRecoveryCodeInput('123456')).toBe(false)
    const [passkeyCode] = newPasskeyRecoveryCodes()
    expect(passkeyCode).toMatch(/^[a-f0-9]{8}(?:-[a-f0-9]{8}){3}$/)
    expect(
      isPasskeyRecoveryCode(normalizeRecoveryCode(passkeyCode.toUpperCase()))
    ).toBe(true)
    expect(isPasskeyRecoveryCode(normalizeRecoveryCode(code))).toBe(false)
  })
})

describe('the passkey challenge cookie', () => {
  it('is read back over HTTPS only with its host prefix', () => {
    vi.stubEnv('NEXTAUTH_URL', 'https://flare.example')
    expect(
      readPasskeyChallengeCookie(
        'theme=dark; __Host-flare-passkey-challenge=abc_123; other=1'
      )
    ).toBe('abc_123')
    expect(readPasskeyChallengeCookie('flare-passkey-challenge=abc')).toBe('')
    expect(readPasskeyChallengeCookie(undefined)).toBe('')
  })

  it('is read back without the host prefix on local HTTP development', () => {
    vi.stubEnv('NEXTAUTH_URL', 'http://localhost:3000')
    expect(readPasskeyChallengeCookie('flare-passkey-challenge=abc')).toBe(
      'abc'
    )
  })
})
