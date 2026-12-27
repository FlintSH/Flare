import { loadSpaBootstrap } from '@/server/spa-data'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  type DashboardPage,
  canOpen,
  canSeeInvites,
  dashboardHome,
  dashboardNavigation,
} from '@/components/dashboard/navigation'

import { ACTION_PERMISSIONS } from '@/lib/permissions/actions'

import { shellConfig } from '../helpers/shell-config'

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  savedUploadSettings: vi.fn(),
  findUserSummary: vi.fn(),
  account: vi.fn(async () => [{ preferences: null, longTags: false }]),
  tags: vi.fn(),
  fileTimeline: vi.fn(),
  fileListPage: vi.fn(),
}))

vi.mock('@/lib/auth/server', () => ({ getServerSession: mocks.session }))
vi.mock('@/lib/config', () => ({
  getConfig: async () => shellConfig,
  getConfigOrDefaults: async () => shellConfig,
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
vi.mock('@/lib/database/prisma', () => ({
  prisma: { $queryRaw: mocks.account },
}))
vi.mock('@/components/theme/initial-theme-styles', () => ({
  initialThemeStyles: () => '',
}))
vi.mock('@/lib/tags/manage', () => ({ listTags: mocks.tags }))
vi.mock('@/lib/folders/service', () => ({ listFolders: async () => [] }))
vi.mock('@/lib/files/list', () => ({
  accountFileTypes: async () => ['image/png'],
  fileListPage: mocks.fileListPage,
}))
vi.mock('@/lib/files/timeline', () => ({ fileTimeline: mocks.fileTimeline }))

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

describe('answers sent with a dashboard page', () => {
  const answers = async (href: DashboardPage, address: string = href) =>
    (
      await loadSpaBootstrap(
        new Request(`http://localhost${address}`),
        href,
        ''
      )
    ).answers

  beforeEach(() => {
    mocks.account.mockReset()
    mocks.tags.mockReset()
    mocks.tags.mockResolvedValue([{ id: 'tag' }])
    mocks.fileTimeline.mockReset()
    mocks.fileTimeline.mockRejectedValue(new Error('not needed here'))
    mocks.fileListPage.mockReset()
  })

  it('are what the page asks for, as far as the account may', async () => {
    signedIn('files.read')
    const everyones = {
      '/api/customization/preferences': { data: { themeMode: 'inherit' } },
    }
    const lists = { '/api/tags': [{ id: 'tag' }], '/api/folders': [] }
    expect(await answers('/dashboard')).toEqual({
      ...everyones,
      ...lists,
      '/api/files/types': { types: ['image/png'] },
    })
    signedIn(...ACTION_PERMISSIONS.viewLinks)
    expect(await answers('/dashboard/urls')).toEqual(everyones)

    signedIn('files.upload')
    expect(await answers('/dashboard/upload')).toEqual(everyones)
    signedIn('files.upload', 'files.read')
    expect(await answers('/dashboard/upload')).toEqual({
      ...everyones,
      ...lists,
    })
  })

  it('leave out a list that can’t be read, and don’t read a long one', async () => {
    signedIn('files.read')
    mocks.account.mockResolvedValueOnce([{ preferences: null, longTags: true }])
    const long = await answers('/dashboard')
    expect(long?.['/api/tags']).toBeUndefined()
    expect(long?.['/api/folders']).toEqual([])
    expect(mocks.tags).not.toHaveBeenCalled()

    mocks.tags.mockRejectedValue(new Error('gone'))
    expect((await answers('/dashboard'))?.['/api/tags']).toBeUndefined()
    mocks.account.mockRejectedValue(new Error('gone'))
    expect(await answers('/dashboard')).toBeUndefined()
  })

  it('stay out of a navigation and a redirect', async () => {
    signedIn('files.read')
    expect(
      await answers('/dashboard', '/_flare/data?path=/dashboard')
    ).toBeUndefined()
    signedIn()
    expect(await answers('/dashboard')).toBeUndefined()
    expect(mocks.tags).not.toHaveBeenCalled()
  })

  it.each([1, 49])(
    'leaves a changed library out of the page if one of %i files disappears while opening it',
    async (total) => {
      mocks.session.mockResolvedValue({
        user: {
          id: 'member',
          sessionId: 'browser',
          permissions: ['files.read'],
          roles: [],
        },
      })
      const from = '2026-03-01T00:00:00.000Z'
      const to = '2026-04-01T00:00:00.000Z'
      const snapshot = '2026-03-15T12:00:00.000Z'
      mocks.fileTimeline.mockResolvedValue({
        snapshot,
        groupBy: 'none',
        timezone: 'UTC',
        total,
        buckets: [{ key: from, from, to, count: total, offset: 0 }],
      })
      const page = (count: number) => ({
        pagination: { total: count },
        files: Array.from({ length: Math.min(count, 48) }, (_, index) => ({
          id: String(index),
          uploadedAt: new Date(from),
        })),
      })
      mocks.fileListPage.mockResolvedValueOnce(page(total))
      const unchanged = await openDashboardPage('/dashboard')
      expect(unchanged.page).toMatchObject({
        kind: 'dashboard',
        initialLibrary: {
          timeline: { total, snapshot },
          pages: {
            [`${from}:1`]: expect.arrayContaining([
              expect.objectContaining({ id: '0' }),
            ]),
          },
        },
      })
      mocks.fileListPage.mockResolvedValueOnce(page(total - 1))
      const changed = await openDashboardPage('/dashboard')
      expect(changed.page).toEqual({ kind: 'dashboard' })
      expect(mocks.fileListPage).toHaveBeenCalledTimes(2)
    }
  )

  it.each([
    ['flare-timezone=Asia/Kolkata', ['Asia/Kolkata', 'UTC']],
    ['', ['UTC', 'UTC']],
  ])('group the library in the zone of %j first', async (cookie, zones) => {
    mocks.session.mockResolvedValue({
      user: {
        id: 'member',
        sessionId: 'browser',
        permissions: ['files.read'],
        roles: [],
      },
    })
    const asked: (string | null)[] = []
    mocks.fileTimeline.mockImplementation(async (_, params) => {
      asked.push(params.get('timezone'))
      throw new Error('unknown zone')
    })
    await loadSpaBootstrap(
      new Request('http://localhost/dashboard', { headers: { cookie } }),
      '/dashboard',
      ''
    )
    expect(asked).toEqual(zones)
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
