import { loadSpaBootstrap } from '@/server/spa-data'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { DEFAULT_APPEARANCE } from '@/lib/customization/defaults'

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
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
  savedUploadSettings: async () => null,
}))
vi.mock('@/lib/users/admin', () => ({
  findUserSummary: mocks.findUserSummary,
}))

const signedIn = (...permissions: string[]) =>
  mocks.session.mockResolvedValue({
    user: { id: 'auditor', permissions, roles: [] },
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

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findUserSummary.mockResolvedValue({ id: 'user-7', name: 'Robin' })
})

describe('audit page', () => {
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
