import { loadSpaBootstrap } from '@/server/spa-data'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { DEFAULT_APPEARANCE } from '@/lib/customization/defaults'

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  user: vi.fn(),
  config: vi.fn(),
  recovery: vi.fn(),
}))

const shellConfig = {
  settings: {
    appearance: { theme: 'system' },
    customization: { published: DEFAULT_APPEARANCE },
    general: {
      credits: { showFooter: true },
      mcp: { enabled: false },
      storage: {
        maxUploadSize: { value: 100, unit: 'MB', unlimited: false },
        quotas: { enabled: false, default: { value: 1, unit: 'GB' } },
      },
    },
  },
}

vi.mock('@/lib/auth/server', () => ({ getRequestSession: mocks.session }))
vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    user: { findUnique: mocks.user },
    role: { findUnique: async () => ({ permissions: [] }) },
  },
}))
vi.mock('@/lib/config', () => ({
  getConfig: mocks.config,
  getConfigOrDefaults: async () => shellConfig,
}))
vi.mock('@/lib/uploads/saved-settings', () => ({
  ownFolder: async () => null,
  savedUploadSettings: async () => null,
}))
vi.mock('@/lib/customization/recovery', () => ({
  isAppearanceRecovery: mocks.recovery,
}))
vi.mock('@/lib/setup/status', () => ({
  isSetupComplete: async () => true,
  pageSetupStatus: async () => true,
}))

function toQuery(params: Record<string, string | string[] | undefined> = {}) {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (Array.isArray(value)) {
      for (const item of value) search.append(key, item)
    } else if (value !== undefined) {
      search.set(key, value)
    }
  }
  const str = search.toString()
  return str ? `?${str}` : ''
}

function openRoute(
  pathname: string,
  params?: Record<string, string | string[] | undefined>
) {
  const search = toQuery(params)
  return loadSpaBootstrap(
    new Request(`http://localhost${pathname}${search}`),
    pathname,
    search
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.session.mockResolvedValue({
    user: { id: 'operator', permissions: ['administrator'], roles: [] },
  })
  mocks.user.mockResolvedValue({})
  mocks.recovery.mockResolvedValue(false)
})

describe('settings permission and legacy navigation', () => {
  it('does not read instance settings for a signed-out visitor', async () => {
    mocks.session.mockResolvedValue(null)
    const bootstrap = await openRoute('/dashboard/settings', {
      section: 'appearance',
    })
    expect(bootstrap.redirectTo).toBe('/auth/login')
    expect(bootstrap.page).toBeUndefined()
    expect(mocks.user).not.toHaveBeenCalled()
    expect(mocks.config).not.toHaveBeenCalled()
  })

  it.each([{ permissions: [] }, { permissions: ['files.upload'] }])(
    'requires settings.read from the current session before reading private configuration: %j',
    async (user) => {
      mocks.session.mockResolvedValue({
        user: { id: 'operator', roles: [], ...user },
      })
      const bootstrap = await openRoute('/dashboard/settings', {
        section: 'appearance',
      })
      expect(bootstrap.redirectTo).toBe('/dashboard/profile')
      expect(bootstrap.page).toBeUndefined()
      expect(mocks.config).not.toHaveBeenCalled()
    }
  )

  it('sends a former administrator to personal appearance without recovery', async () => {
    mocks.session.mockResolvedValue({
      user: { id: 'operator', permissions: [], roles: [] },
    })
    const bootstrap = await openRoute('/dashboard/customize', { recovery: '1' })
    expect(bootstrap.redirectTo).toBe('/dashboard/profile?section=account')
    expect(mocks.config).not.toHaveBeenCalled()
  })

  it.each([
    ['appearance', 'appearance'],
    ['advanced', 'appearance'],
    ['about', 'general'],
    ['access', 'access'],
    ['https://untrusted.example', 'general'],
    ['appearance&recovery=1', 'general'],
    [['appearance', 'advanced'], 'general'],
  ])(
    'loads an authorized section without exposing email credentials: %s',
    async (section, expected) => {
      mocks.config.mockResolvedValue({
        settings: {
          appearance: { theme: 'system' },
          customization: { published: DEFAULT_APPEARANCE },
          email: { smtp: { password: 'private-mail-password' } },
          general: {
            credits: { showFooter: true },
            mcp: { enabled: false },
            oidc: { clientSecret: 'private-oidc-secret' },
            storage: {
              maxUploadSize: { value: 100, unit: 'MB', unlimited: false },
              quotas: { enabled: false, default: { value: 1, unit: 'GB' } },
              s3: {
                secretAccessKey: 'private-s3-secret',
                accessKeyId: 'private-s3-key',
              },
            },
          },
        },
      })
      mocks.recovery.mockResolvedValue(false)
      const bootstrap = await openRoute('/dashboard/settings', { section })
      expect(bootstrap.redirectTo).toBeUndefined()
      expect(bootstrap.page?.kind).toBe('settings')
      if (bootstrap.page?.kind !== 'settings') {
        throw new Error('Expected settings page payload')
      }
      expect(bootstrap.page.initialSection).toBe(expected)
      expect(bootstrap.page.initialConfig.settings.email.smtp.password).toBe('')
      expect(JSON.stringify(bootstrap.page)).not.toContain(
        'private-mail-password'
      )
      expect(JSON.stringify(bootstrap.page)).not.toContain(
        'private-oidc-secret'
      )
      expect(JSON.stringify(bootstrap.page)).not.toContain('private-s3-secret')
      expect(JSON.stringify(bootstrap.page)).not.toContain('private-s3-key')
    }
  )

  it.each([
    ['1', '&recovery=1'],
    ['true', ''],
    ['1&section=advanced', ''],
    [undefined, ''],
  ])(
    'preserves only the explicit admin recovery flag: %s',
    async (recovery, suffix) => {
      const bootstrap = await openRoute('/dashboard/customize', { recovery })
      expect(bootstrap.redirectTo).toBe(
        `/dashboard/settings?section=appearance${suffix}`
      )
    }
  )

  it('preserves existing upload-profile and integration links', async () => {
    const uploadProfiles = await openRoute('/dashboard/upload-profiles')
    expect(uploadProfiles.redirectTo).toBe(
      '/dashboard/profile?section=uploads#upload-profiles'
    )
    const integrations = await openRoute('/dashboard/integrations')
    expect(integrations.redirectTo).toBe(
      '/dashboard/profile?section=integrations'
    )
  })

  it('requires sign-in before redirecting old personal configuration pages', async () => {
    mocks.session.mockResolvedValue(null)
    const uploadProfiles = await openRoute('/dashboard/upload-profiles')
    expect(uploadProfiles.redirectTo).toBe('/auth/login')
    const integrations = await openRoute('/dashboard/integrations')
    expect(integrations.redirectTo).toBe('/auth/login')
  })
})

describe('profile section compatibility', () => {
  it.each([
    ['account', 'account'],
    ['appearance', 'account'],
    ['security', 'security'],
    ['uploads', 'uploads'],
    ['embeds', 'embeds'],
    ['integrations', 'integrations'],
    ['data', 'data'],
    ['advanced', 'account'],
    [['appearance', 'uploads'], 'account'],
  ])('loads the canonical section for %s', async (section, expected) => {
    mocks.user.mockResolvedValue({
      id: 'operator',
      storageUsed: 0,
      preferences: {},
      _count: { files: 0, shortenedUrls: 0 },
    })
    mocks.config.mockResolvedValue(shellConfig)
    const bootstrap = await openRoute('/dashboard/profile', { section })
    expect(bootstrap.redirectTo).toBeUndefined()
    expect(bootstrap.page?.kind).toBe('profile')
    if (bootstrap.page?.kind !== 'profile') {
      throw new Error('Expected profile page payload')
    }
    expect(bootstrap.page.initialSection).toBe(expected)
  })

  describe('invites', () => {
    const open = (
      permissions: string[],
      searchParams: Record<string, string>
    ) => {
      mocks.session.mockResolvedValue({
        user: { id: 'inviter', permissions, roles: [] },
      })
      mocks.user.mockResolvedValue({
        id: 'inviter',
        storageUsed: 0,
        preferences: {},
        _count: { files: 0, shortenedUrls: 0 },
      })
      mocks.config.mockResolvedValue(shellConfig)
      return openRoute('/dashboard/profile', searchParams)
    }

    it.each([
      [['administrator']],
      [['users.read', 'invites.create']],
      [['users.read', 'invites.manage']],
    ])(
      'sends people who can open Users › Invites there: %j',
      async (permissions) => {
        const redirected = await open(permissions, { section: 'invites' })
        expect(redirected.redirectTo).toBe('/dashboard/users?tab=invites')
        expect(mocks.user).not.toHaveBeenCalled()
        // Starting a new invite carries over, and nothing else does.
        const withNew = await open(permissions, {
          section: 'invites',
          new: 'invite',
        })
        expect(withNew.redirectTo).toBe(
          '/dashboard/users?tab=invites&new=invite'
        )
        const withOther = await open(permissions, {
          section: 'invites',
          new: 'token',
        })
        expect(withOther.redirectTo).toBe('/dashboard/users?tab=invites')
        // Their Profile has no Invites section to show.
        const account = await open(permissions, { section: 'account' })
        expect(account.page?.kind).toBe('profile')
        if (account.page?.kind !== 'profile') {
          throw new Error('Expected profile page payload')
        }
        expect(account.page.invitesInUsers).toBe(true)
      }
    )

    it.each([
      // Members who may invite but cannot open Users.
      [['invites.create']],
      [['invites.create', 'invites.manage']],
      // Users has no Invites tab for someone who can do nothing with invites.
      [['users.read']],
    ])('keeps Profile › Invites for everyone else: %j', async (permissions) => {
      const bootstrap = await open(permissions, { section: 'invites' })
      expect(bootstrap.redirectTo).toBeUndefined()
      expect(bootstrap.page?.kind).toBe('profile')
      if (bootstrap.page?.kind !== 'profile') {
        throw new Error('Expected profile page payload')
      }
      expect(bootstrap.page.initialSection).toBe('invites')
      expect(bootstrap.page.invitesInUsers).toBe(false)
    })
  })

  it('still requires sign-in before loading an aliased section', async () => {
    mocks.session.mockResolvedValue(null)
    const bootstrap = await openRoute('/dashboard/profile', {
      section: 'appearance',
    })
    expect(bootstrap.redirectTo).toBe('/auth/login')
    expect(mocks.user).not.toHaveBeenCalled()
    expect(mocks.config).not.toHaveBeenCalled()
  })
})
