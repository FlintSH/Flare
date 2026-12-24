import type { ConnectPageData } from '@/client/bootstrap'
import { loadSpaBootstrap } from '@/server/spa-data'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ADMIN_SCOPES } from '@/lib/integrations/bearer-routes'

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  administrationOn: vi.fn(),
}))

vi.mock('@/lib/auth/server', () => ({ getRequestSession: mocks.session }))
vi.mock('@/lib/customization/recovery', () => ({
  isAppearanceRecovery: async () => false,
}))
vi.mock('@/lib/setup/status', () => ({ pageSetupStatus: async () => true }))
vi.mock('@/lib/config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/config')>()
  return {
    ...actual,
    getConfigOrDefaults: async () => structuredClone(actual.DEFAULT_CONFIG),
  }
})
vi.mock('@/lib/mcp/settings', () => ({
  mcpEnabled: async () => true,
  administrationOn: mocks.administrationOn,
}))
vi.mock('@/lib/oauth/authorize', () => ({
  readConsentRequest: () => ({
    userId: 'alex',
    clientName: 'Claude Code',
    redirectUri: 'http://localhost:53124/callback',
    scopeCeiling: ['files:read', 'admin:read'],
  }),
}))

/** The scopes the page offers in the consent form. */
async function offered(permissions: string[]) {
  mocks.session.mockResolvedValue({
    user: { id: 'alex', name: 'Alex', permissions },
  })
  const bootstrap = await loadSpaBootstrap(
    new Request('http://localhost:3000/auth/connect?request=request.signature'),
    '/auth/connect',
    '?request=request.signature'
  )
  return (bootstrap.page as ConnectPageData).available
}

beforeEach(() => vi.clearAllMocks())

describe('the consent page', () => {
  it('offers the administration scopes only while administration through MCP is on', async () => {
    mocks.administrationOn.mockResolvedValue(true)
    expect(await offered(['administrator'])).toEqual(
      expect.arrayContaining([...ADMIN_SCOPES])
    )
    mocks.administrationOn.mockResolvedValue(false)
    const off = (await offered(['administrator']))!
    expect(off).toContain('files:read')
    expect(off.filter((scope) => scope.startsWith('admin:'))).toEqual([])
  })

  it('offers only what the role allows, even while it is on', async () => {
    mocks.administrationOn.mockResolvedValue(true)
    const available = await offered([
      'tokens.manage',
      'files.read',
      'users.read',
    ])
    expect(available).toContain('admin:read')
    expect(available).not.toContain('admin:users')
    expect(available).not.toContain('admin:settings')
  })

  it('does not ask for an account that may not connect agents', async () => {
    mocks.administrationOn.mockResolvedValue(true)
    expect(await offered(['files.read'])).toBeNull()
    expect(mocks.administrationOn).not.toHaveBeenCalled()
  })
})
