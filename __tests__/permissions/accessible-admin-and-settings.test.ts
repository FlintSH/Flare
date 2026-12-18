import { beforeEach, describe, expect, it, vi } from 'vitest'

import { DEFAULT_CONFIG } from '@/lib/config'
import { DEFAULT_EMAIL_CONFIG } from '@/lib/email/schema'
import {
  settingsFieldPermission,
  settingsPatchAllowed,
} from '@/lib/permissions/settings'

const mocks = vi.hoisted(() => ({
  readConfig: vi.fn(),
  getEmailConfigForUpdate: vi.fn(),
}))

vi.mock('@/lib/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/config')>()),
  readConfig: mocks.readConfig,
}))

vi.mock('@/lib/email/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/email/config')>()),
  getEmailConfigForUpdate: mocks.getEmailConfigForUpdate,
}))

const { assertAccessibleAdministrator } =
  await import('@/lib/permissions/server')

const oidcEnabledConfig = {
  ...structuredClone(DEFAULT_CONFIG),
  settings: {
    ...structuredClone(DEFAULT_CONFIG.settings),
    general: {
      ...structuredClone(DEFAULT_CONFIG.settings.general),
      oidc: {
        ...structuredClone(DEFAULT_CONFIG.settings.general.oidc),
        enabled: true,
        issuer: 'https://idp.example',
        clientId: 'client-id',
        clientSecret: 'client-secret',
      },
    },
  },
}

function makeTx(administrators: Array<Record<string, unknown>>) {
  return {
    role: {
      findUnique: vi.fn().mockResolvedValue({ permissions: ['files.read'] }),
    },
    user: {
      findMany: vi.fn().mockResolvedValue(administrators),
    },
  } as never
}

function adminUser(overrides: Record<string, unknown> = {}) {
  return {
    id: 'admin-1',
    email: 'admin@example.test',
    password: 'hashed-password',
    oidcSubject: null,
    totpSecret: null,
    passkeyRequired: false,
    emailVerified: new Date(),
    emailVerifiedFor: 'admin@example.test',
    emailVerificationSource: 'email',
    emailExempt: true,
    createdAt: new Date('2026-01-01'),
    _count: { passkeys: 0, passkeyRecoveryCodes: 0 },
    ...overrides,
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.readConfig.mockResolvedValue(oidcEnabledConfig)
  mocks.getEmailConfigForUpdate.mockResolvedValue(DEFAULT_EMAIL_CONFIG)
})

describe('assertAccessibleAdministrator', () => {
  it('rejects an OIDC-only administrator who has local TOTP enrolled', async () => {
    const tx = makeTx([
      adminUser({
        password: null,
        oidcSubject: 'https://idp.example|sub-admin',
        totpSecret: 'v1.encrypted-totp',
      }),
    ])

    await expect(
      assertAccessibleAdministrator(tx, DEFAULT_EMAIL_CONFIG)
    ).rejects.toMatchObject({ status: 409 })
  })

  it('accepts an OIDC-only administrator without TOTP when issuer matches', async () => {
    const tx = makeTx([
      adminUser({
        password: null,
        oidcSubject: 'https://idp.example|sub-admin',
        totpSecret: null,
      }),
    ])

    await expect(
      assertAccessibleAdministrator(tx, DEFAULT_EMAIL_CONFIG)
    ).resolves.toBeUndefined()
  })

  it('rejects a passkey-required administrator who has no passkeys and no passkey recovery codes', async () => {
    const tx = makeTx([
      adminUser({
        passkeyRequired: true,
        _count: { passkeys: 0, passkeyRecoveryCodes: 0 },
      }),
    ])

    await expect(
      assertAccessibleAdministrator(tx, DEFAULT_EMAIL_CONFIG)
    ).rejects.toMatchObject({ status: 409 })
  })

  it('accepts a passkey-required administrator who has a passkey and durable fallback', async () => {
    const tx = makeTx([
      adminUser({
        passkeyRequired: true,
        _count: { passkeys: 1, passkeyRecoveryCodes: 0 },
      }),
    ])

    await expect(
      assertAccessibleAdministrator(tx, DEFAULT_EMAIL_CONFIG)
    ).resolves.toBeUndefined()
  })

  it('accepts a passkey-required administrator with email, recovery codes, and durable fallback', async () => {
    const tx = makeTx([
      adminUser({
        passkeyRequired: true,
        _count: { passkeys: 0, passkeyRecoveryCodes: 3 },
      }),
    ])

    await expect(
      assertAccessibleAdministrator(tx, DEFAULT_EMAIL_CONFIG)
    ).resolves.toBeUndefined()
  })
})

describe('settingsPatchAllowed prototype safety', () => {
  const admin = { permissions: ['administrator'] as const }

  it('rejects inherited Object.prototype keys at top level and under general even for administrators', () => {
    for (const key of [
      'toString',
      'constructor',
      'valueOf',
      'hasOwnProperty',
    ]) {
      expect(settingsFieldPermission(key)).toBeUndefined()
      expect(settingsPatchAllowed(admin, { [key]: {} })).toBe(false)

      expect(settingsFieldPermission(`general.${key}`)).toBeUndefined()
      expect(settingsPatchAllowed(admin, { general: { [key]: {} } })).toBe(
        false
      )
    }
  })

  it('still allows legitimate settings sections for authorized accounts', () => {
    expect(settingsPatchAllowed(admin, { appearance: { theme: 'dark' } })).toBe(
      true
    )
    expect(
      settingsPatchAllowed(
        { permissions: ['settings.security'] },
        { general: { oidc: { enabled: false } } }
      )
    ).toBe(true)
  })
})
