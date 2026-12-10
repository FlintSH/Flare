import CustomizePage from '@/app/(main)/dashboard/customize/page'
import IntegrationsPage from '@/app/(main)/dashboard/integrations/page'
import ProfilePage from '@/app/(main)/dashboard/profile/page'
import SettingsPage from '@/app/(main)/dashboard/settings/page'
import UploadProfilesPage from '@/app/(main)/dashboard/upload-profiles/page'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { DEFAULT_APPEARANCE } from '@/lib/customization/schema'

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  user: vi.fn(),
  config: vi.fn(),
  recovery: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`)
  },
}))
vi.mock('@/lib/auth/page-session', () => ({ getPageSession: mocks.session }))
vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    user: { findUnique: mocks.user },
    role: { findUnique: async () => ({ permissions: [] }) },
  },
}))
vi.mock('@/lib/config', () => ({ getConfig: mocks.config }))
vi.mock('@/lib/uploads/saved-settings', () => ({
  savedUploadSettings: async () => null,
}))
vi.mock('@/lib/customization/recovery', () => ({
  isAppearanceRecovery: mocks.recovery,
}))
vi.mock('@/components/settings/instance-settings', () => ({
  InstanceSettings: () => null,
}))
vi.mock('@/components/profile', () => ({ ProfileClient: () => null }))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.session.mockResolvedValue({
    user: { id: 'operator', permissions: ['administrator'], roles: [] },
  })
  mocks.user.mockResolvedValue({})
})

describe('settings permission and legacy navigation', () => {
  it('does not read instance settings for a signed-out visitor', async () => {
    mocks.session.mockResolvedValue(null)
    await expect(
      SettingsPage({ searchParams: Promise.resolve({ section: 'appearance' }) })
    ).rejects.toThrow('redirect:/auth/login')
    expect(mocks.user).not.toHaveBeenCalled()
    expect(mocks.config).not.toHaveBeenCalled()
    expect(mocks.recovery).not.toHaveBeenCalled()
  })

  it.each([{ permissions: [] }, { permissions: ['files.upload'] }])(
    'requires settings.read from the current session before reading private configuration: %j',
    async (user) => {
      mocks.session.mockResolvedValue({ user: { id: 'operator', ...user } })
      await expect(
        SettingsPage({
          searchParams: Promise.resolve({ section: 'appearance' }),
        })
      ).rejects.toThrow('redirect:/dashboard/profile')
      expect(mocks.config).not.toHaveBeenCalled()
      expect(mocks.recovery).not.toHaveBeenCalled()
    }
  )

  it('sends a former administrator to personal appearance without recovery', async () => {
    mocks.session.mockResolvedValue({
      user: { id: 'operator', permissions: [] },
    })
    await expect(
      CustomizePage({ searchParams: Promise.resolve({ recovery: '1' }) })
    ).rejects.toThrow('redirect:/dashboard/profile?section=account')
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
          email: { smtp: { password: 'private-mail-password' } },
          general: {
            oidc: { clientSecret: 'private-oidc-secret' },
            storage: {
              s3: {
                secretAccessKey: 'private-s3-secret',
                accessKeyId: 'private-s3-key',
              },
            },
          },
        },
      })
      mocks.recovery.mockResolvedValue(false)
      const page = await SettingsPage({
        searchParams: Promise.resolve({ section }),
      })
      expect(page.props.initialSection).toBe(expected)
      expect(page.props.initialConfig.settings.email.smtp.password).toBe('')
      expect(JSON.stringify(page.props)).not.toContain('private-mail-password')
      expect(JSON.stringify(page.props)).not.toContain('private-oidc-secret')
      expect(JSON.stringify(page.props)).not.toContain('private-s3-secret')
      expect(JSON.stringify(page.props)).not.toContain('private-s3-key')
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
      await expect(
        CustomizePage({ searchParams: Promise.resolve({ recovery }) })
      ).rejects.toThrow(
        `redirect:/dashboard/settings?section=appearance${suffix}`
      )
    }
  )

  it('preserves existing upload-profile and integration links', async () => {
    await expect(UploadProfilesPage()).rejects.toThrow(
      'redirect:/dashboard/profile?section=uploads'
    )
    await expect(IntegrationsPage()).rejects.toThrow(
      'redirect:/dashboard/profile?section=integrations'
    )
  })

  it('requires sign-in before redirecting old personal configuration pages', async () => {
    mocks.session.mockResolvedValue(null)
    await expect(UploadProfilesPage()).rejects.toThrow('redirect:/auth/login')
    await expect(IntegrationsPage()).rejects.toThrow('redirect:/auth/login')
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
    mocks.config.mockResolvedValue({
      settings: {
        customization: { published: DEFAULT_APPEARANCE },
        general: {
          storage: {
            quotas: { enabled: false, default: { value: 1, unit: 'GB' } },
          },
        },
      },
    })
    const page = await ProfilePage({
      searchParams: Promise.resolve({ section }),
    })
    expect(page.props.initialSection).toBe(expected)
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
      mocks.config.mockResolvedValue({
        settings: {
          customization: { published: DEFAULT_APPEARANCE },
          general: {
            storage: {
              quotas: { enabled: false, default: { value: 1, unit: 'GB' } },
            },
          },
        },
      })
      return ProfilePage({ searchParams: Promise.resolve(searchParams) })
    }

    it.each([
      [['administrator']],
      [['users.read', 'invites.create']],
      [['users.read', 'invites.manage']],
    ])(
      'sends people who can open Users › Invites there: %j',
      async (permissions) => {
        await expect(open(permissions, { section: 'invites' })).rejects.toThrow(
          'redirect:/dashboard/users?tab=invites'
        )
        expect(mocks.user).not.toHaveBeenCalled()
        // Starting a new invite carries over, and nothing else does.
        await expect(
          open(permissions, { section: 'invites', new: 'invite' })
        ).rejects.toThrow('redirect:/dashboard/users?tab=invites&new=invite')
        await expect(
          open(permissions, { section: 'invites', new: 'token' })
        ).rejects.toThrow(/^redirect:\/dashboard\/users\?tab=invites$/)
        // Their Profile has no Invites section to show.
        const page = await open(permissions, { section: 'account' })
        expect(page.props.invitesInUsers).toBe(true)
      }
    )

    it.each([
      // Members who may invite but cannot open Users.
      [['invites.create']],
      [['invites.create', 'invites.manage']],
      // Users has no Invites tab for someone who can do nothing with invites.
      [['users.read']],
    ])('keeps Profile › Invites for everyone else: %j', async (permissions) => {
      const page = await open(permissions, { section: 'invites' })
      expect(page.props.initialSection).toBe('invites')
      expect(page.props.invitesInUsers).toBe(false)
    })
  })

  it('still requires sign-in before loading an aliased section', async () => {
    mocks.session.mockResolvedValue(null)
    await expect(
      ProfilePage({ searchParams: Promise.resolve({ section: 'appearance' }) })
    ).rejects.toThrow('redirect:/auth/login')
    expect(mocks.user).not.toHaveBeenCalled()
    expect(mocks.config).not.toHaveBeenCalled()
  })
})
