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
  findUserSummary: vi.fn(),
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
vi.mock('@/lib/users/admin', () => ({
  findUserSummary: mocks.findUserSummary,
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

/** The person the page names for the address, as it hands it to the log. */
async function named(address: Record<string, string>) {
  const search = new URLSearchParams(address).toString()
  const bootstrap = await loadSpaBootstrap(
    new Request(
      `http://localhost/dashboard/audit${search ? `?${search}` : ''}`
    ),
    '/dashboard/audit',
    search
  )
  expect(bootstrap.redirectTo).toBeUndefined()
  expect(bootstrap.page?.kind).toBe('audit')
  return bootstrap.page?.kind === 'audit' ? bootstrap.page.initialPerson : null
}

describe('audit page', () => {
  beforeEach(() => {
    mocks.findUserSummary.mockReset()
    mocks.findUserSummary.mockResolvedValue({ id: 'user-7', name: 'Robin' })
  })

  it('names the account in the address for someone who can list accounts', async () => {
    signedIn('audit.read', 'users.read')
    expect(await named({ actorId: 'user-7' })).toEqual({
      id: 'user-7',
      name: 'Robin',
    })
    expect(mocks.findUserSummary).toHaveBeenCalledWith({ id: 'user-7' })
  })

  it('does not look the account up for someone who can only read the log', async () => {
    signedIn('audit.read')
    expect(await named({ actorId: 'user-7' })).toBeNull()
    expect(mocks.findUserSummary).not.toHaveBeenCalled()
  })

  it('looks nobody up without an account in the address', async () => {
    signedIn('administrator')
    expect(await named({ q: 'profile' })).toBeNull()
    expect(mocks.findUserSummary).not.toHaveBeenCalled()
  })

  it('names nobody when the account is gone or cannot be read', async () => {
    signedIn('administrator')
    mocks.findUserSummary.mockResolvedValue(null)
    expect(await named({ actorId: 'user-7' })).toBeNull()
    mocks.findUserSummary.mockRejectedValue(new Error('database down'))
    expect(await named({ actorId: 'user-7' })).toBeNull()
  })
})
