import { describe, expect, it } from 'vitest'

import { DEFAULT_CONFIG, configSchema } from '@/lib/config'
import { isOidcProviderConfigured } from '@/lib/config/oidc'

const complete = {
  enabled: true,
  issuer: 'https://idp.example.com',
  clientId: 'client-id',
  clientSecret: 'client-secret',
  buttonText: 'Sign in with SSO',
}

describe('isOidcProviderConfigured', () => {
  it('is true when enabled with issuer, clientId, and clientSecret all set', () => {
    expect(isOidcProviderConfigured(complete)).toBe(true)
  })

  it.each([
    ['enabled', false],
    ['issuer', ''],
    ['clientId', ''],
    ['clientSecret', ''],
  ] as const)('is false when %s is missing', (field, value) => {
    expect(isOidcProviderConfigured({ ...complete, [field]: value })).toBe(
      false
    )
  })
})

describe('OIDC configuration migration', () => {
  it('defaults to SSO disabled when an older configuration has no OIDC settings', () => {
    const { oidc: _oidc, ...generalWithoutOidc } =
      DEFAULT_CONFIG.settings.general
    const parsed = configSchema.parse({
      ...DEFAULT_CONFIG,
      settings: {
        ...DEFAULT_CONFIG.settings,
        general: {
          ...generalWithoutOidc,
          registrations: { enabled: false, disabledMessage: 'Invite only' },
        },
      },
    })

    expect(parsed.settings.general.oidc).toMatchObject({
      enabled: false,
      autoProvision: true,
      requireEmailVerified: true,
      enforceSso: false,
    })
    expect(parsed.settings.general.registrations).toEqual({
      enabled: false,
      disabledMessage: 'Invite only',
      // Older documents gain the default member invite limits.
      inviteLimits: { activeInvites: 5, usesPerInvite: 1, lifetimeDays: 30 },
    })
  })
})
