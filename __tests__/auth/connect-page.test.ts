import { type ReactElement, isValidElement } from 'react'

import type { ConnectPageData } from '@/client/bootstrap'
import AuthConnectPage from '@/client/pages/auth-connect'
import { loadSpaBootstrap } from '@/server/spa-data'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ConnectForm } from '@/components/auth/connect-form'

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

/** The props the page gives the consent form. */
async function formProps(permissions: string[]) {
  mocks.session.mockResolvedValue({
    user: { id: 'alex', name: 'Alex', permissions },
  })
  const bootstrap = await loadSpaBootstrap(
    new Request('http://localhost:3000/auth/connect?request=request.signature'),
    '/auth/connect',
    '?request=request.signature'
  )
  const page = AuthConnectPage({ data: bootstrap.page as ConnectPageData })
  const find = (node: unknown): ReactElement | null => {
    if (!isValidElement(node)) return null
    if (node.type === ConnectForm) return node
    const { children } = node.props as { children?: unknown }
    for (const child of [children].flat()) {
      const found = find(child)
      if (found) return found
    }
    return null
  }
  return find(page)!.props as Parameters<typeof ConnectForm>[0]
}

beforeEach(() => vi.clearAllMocks())

describe('the consent page', () => {
  it('offers the administration scopes only while administration through MCP is on', async () => {
    mocks.administrationOn.mockResolvedValue(true)
    expect((await formProps(['administrator'])).available).toEqual(
      expect.arrayContaining([...ADMIN_SCOPES])
    )
    mocks.administrationOn.mockResolvedValue(false)
    const off = (await formProps(['administrator'])).available!
    expect(off).toContain('files:read')
    expect(off.filter((scope) => scope.startsWith('admin:'))).toEqual([])
  })

  it('offers only what the role allows, even while it is on', async () => {
    mocks.administrationOn.mockResolvedValue(true)
    const available = (
      await formProps(['tokens.manage', 'files.read', 'users.read'])
    ).available!
    expect(available).toContain('admin:read')
    expect(available).not.toContain('admin:users')
    expect(available).not.toContain('admin:settings')
  })

  it('does not ask for an account that may not connect agents', async () => {
    mocks.administrationOn.mockResolvedValue(true)
    expect((await formProps(['files.read'])).available).toBeNull()
    expect(mocks.administrationOn).not.toHaveBeenCalled()
  })
})
