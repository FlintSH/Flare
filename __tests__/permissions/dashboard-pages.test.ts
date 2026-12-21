import { loadSpaBootstrap } from '@/server/spa-data'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  type DashboardPage,
  canOpen,
  canSeeInvites,
  dashboardHome,
  dashboardNavigation,
} from '@/components/dashboard/navigation'

import { DEFAULT_APPEARANCE } from '@/lib/customization/defaults'

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  savedUploadSettings: vi.fn(),
}))

const baseConfig = {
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
vi.mock('@/lib/config', () => ({
  getConfig: async () => baseConfig,
  getConfigOrDefaults: async () => baseConfig,
}))
vi.mock('@/lib/customization/recovery', () => ({
  isAppearanceRecovery: async () => false,
}))
vi.mock('@/lib/setup/status', () => ({
  isSetupComplete: async () => true,
  pageSetupStatus: async () => true,
}))
vi.mock('@/lib/uploads/saved-settings', () => ({
  ownFolder: async () => null,
  savedUploadSettings: mocks.savedUploadSettings,
}))

const signedIn = (...permissions: string[]) =>
  mocks.session.mockResolvedValue({
    user: { id: 'member', permissions, roles: [] },
  })

const everyPage = (): DashboardPage[] => {
  const { workspace, admin } = dashboardNavigation({
    permissions: ['administrator'],
  })
  return [...workspace, ...admin].map((item) => item.href as DashboardPage)
}

const openDashboardPage = (href: DashboardPage) =>
  loadSpaBootstrap(new Request(`http://localhost${href}`), href, '')

beforeEach(() => {
  mocks.session.mockReset()
  mocks.savedUploadSettings.mockReset()
  mocks.savedUploadSettings.mockResolvedValue({
    effective: {},
    has: { profiles: false },
  })
})

describe('dashboard page access', () => {
  it.each(everyPage())(
    'sends a signed-out visitor from %s to sign-in',
    async (href) => {
      mocks.session.mockResolvedValue(null)
      const bootstrap = await openDashboardPage(href)
      expect(bootstrap.redirectTo).toBe('/auth/login')
      expect(bootstrap.page).toBeUndefined()
    }
  )

  it.each(everyPage())(
    'sends someone whose roles do not allow %s to Profile',
    async (href) => {
      signedIn()
      const bootstrap = await openDashboardPage(href)
      expect(bootstrap.redirectTo).toBe('/dashboard/profile')
      expect(bootstrap.page).toBeUndefined()
    }
  )

  it('sends people without users.read from Users to Profile, like the other pages', async () => {
    signedIn('files.read')
    const bootstrap = await openDashboardPage('/dashboard/users')
    expect(bootstrap.redirectTo).toBe('/dashboard/profile')
    expect(bootstrap.page).toBeUndefined()
  })

  it('opens a page with exactly the permissions the navigation lists for it', async () => {
    signedIn('pastes.create')
    const denied = await openDashboardPage('/dashboard/paste')
    expect(denied.redirectTo).toBe('/dashboard/profile')
    expect(denied.page).toBeUndefined()

    signedIn('pastes.create', 'files.upload')
    const opened = await openDashboardPage('/dashboard/paste')
    expect(opened.redirectTo).toBeUndefined()
    expect(opened.page?.kind).toBe('paste')
    if (opened.page?.kind !== 'paste') {
      throw new Error('Expected paste page payload')
    }
    expect(opened.page.owner).toBe('member')
    expect(canOpen({ permissions: [] }, '/dashboard/profile')).toBe(true)
  })

  it('leads the brand to Files, or to Profile without files.read', () => {
    expect(dashboardHome({ permissions: ['files.read'] })).toBe('/dashboard')
    expect(dashboardHome({ permissions: ['files.upload'] })).toBe(
      '/dashboard/profile'
    )
  })

  it('shows the Invites tab to people who can invite or review invites', () => {
    expect(canSeeInvites({ permissions: ['users.read'] })).toBe(false)
    expect(canSeeInvites({ permissions: ['invites.create'] })).toBe(true)
    expect(canSeeInvites({ permissions: ['invites.manage'] })).toBe(true)
  })
})
