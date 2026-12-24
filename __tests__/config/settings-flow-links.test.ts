// @vitest-environment jsdom
import { createElement } from 'react'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InstanceSettings } from '@/components/settings/instance-settings'
import { SearchIndexing } from '@/components/settings/search-indexing'

import { DEFAULT_CONFIG, type FlareConfig } from '@/lib/config'

const session = vi.hoisted(() => ({ permissions: [] as string[] }))
const address = vi.hoisted(() => ({ section: 'access' }))
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: () => {} }) }))
vi.mock('@/lib/auth/client', () => ({
  useSession: () => ({
    status: 'authenticated',
    data: { user: { id: 'operator', permissions: session.permissions } },
  }),
}))
vi.mock('@/lib/router/navigation', () => ({
  useRouter: () => ({ refresh: () => {}, replace: () => {}, push: () => {} }),
  usePathname: () => '/dashboard/settings',
  useSearchParams: () => new URLSearchParams(`section=${address.section}`),
  useLinkStatus: () => ({ pending: false }),
}))
vi.mock('@/components/shared/image', () => ({
  default: () => null,
  Image: () => null,
}))
vi.mock('@/components/customization/customization-studio', () => ({
  CustomizationStudio: () => null,
}))
vi.mock('@/components/email/email-settings', () => ({
  EmailSettings: () => null,
}))

function show(
  section: 'access' | 'storage',
  change: (config: FlareConfig) => void = () => {}
) {
  address.section = section
  window.history.replaceState(
    null,
    '',
    `/dashboard/settings?section=${section}`
  )
  const initialConfig = structuredClone(DEFAULT_CONFIG)
  change(initialConfig)
  render(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(InstanceSettings, {
        initialConfig,
        initialSection: section,
        buildInfo: {
          version: '3.1.0',
          channel: 'stable',
          commitSha: null,
          commitUrl: null,
        },
        recovery: false,
        initialEveryoneCanInvite: false,
        publicAddress: null,
      })
    )
  )
}
const link = (name: string) =>
  screen.queryByRole('link', { name }) as HTMLAnchorElement | null

beforeEach(() => {
  session.permissions = ['administrator']
  Element.prototype.scrollIntoView = () => {}
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
  vi.stubGlobal(
    'matchMedia',
    () =>
      ({
        matches: false,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
      }) as unknown as MediaQueryList
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ data: {} }))
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('the MCP server card', () => {
  it('links to where an agent is connected once the server is saved on', () => {
    show('access', (config) => {
      config.settings.general.mcp = { enabled: true, administration: false }
    })
    expect(link('Connect an agent')?.getAttribute('href')).toBe(
      '/dashboard/profile?section=integrations&new=agent#connections'
    )
  })

  it('offers the link only to someone who can open Integrations', () => {
    session.permissions = ['settings.security', 'settings.general']
    show('access', (config) => {
      config.settings.general.mcp = { enabled: true, administration: false }
    })
    expect(
      screen.getByRole('switch', { name: 'Enable the MCP server' })
    ).toBeTruthy()
    expect(link('Connect an agent')).toBeNull()
    expect(screen.getByText('Read the agents guide')).toBeTruthy()
    cleanup()

    session.permissions = ['settings.security', 'tokens.manage']
    show('access', (config) => {
      config.settings.general.mcp = { enabled: true, administration: false }
    })
    expect(link('Connect an agent')).not.toBeNull()
  })

  it('has nowhere to send people until the switch is saved', () => {
    show('access', (config) => {
      config.settings.general.mcp = { enabled: false, administration: false }
    })
    expect(link('Connect an agent')).toBeNull()
    fireEvent.click(
      screen.getByRole('switch', { name: 'Enable the MCP server' })
    )
    expect(link('Connect an agent')).toBeNull()
  })
})

describe('the storage quotas card', () => {
  const quota = () =>
    screen.getByRole('spinbutton', {
      name: 'Data quota per user',
    }) as HTMLInputElement
  const unit = () =>
    screen.getByRole('combobox', {
      name: 'Data quota per user unit',
    }) as HTMLButtonElement

  it('lets the quota be set only while user quotas are on', () => {
    show('storage', (config) => {
      config.settings.general.storage.quotas.enabled = false
    })
    expect(quota().disabled).toBe(true)
    expect(unit().disabled).toBe(true)
    fireEvent.click(screen.getByRole('switch', { name: 'User quotas' }))
    expect(quota().disabled).toBe(false)
    expect(unit().disabled).toBe(false)
    fireEvent.click(screen.getByRole('switch', { name: 'User quotas' }))
    expect(quota().disabled).toBe(true)
  })

  it('names the permission that exempts someone, and links to Roles', () => {
    show('storage')
    expect(
      screen.getByText(
        /Applies to everyone except users with “Bypass storage quota”\./
      )
    ).toBeTruthy()
    expect(link('Manage roles')?.getAttribute('href')).toBe('/dashboard/roles')
  })

  it('leaves the link out for someone who cannot manage roles', () => {
    session.permissions = ['settings.read', 'settings.storage']
    show('storage')
    expect(screen.getByText(/Bypass storage quota/)).toBeTruthy()
    expect(link('Manage roles')).toBeNull()
  })
})
describe('existing files in Search settings', () => {
  const saved = { visualSearch: false, ocr: true }
  const showIndex = (queued = 48, failed = 0, cachedQueue = queued) => {
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity } },
    })
    client.setQueryData(['settings', 'search-index', false, true], {
      queued,
      failed,
      accounts: [],
      accountCount: 0,
      failures: [],
      ocr: {
        enabled: true,
        model: { status: 'ready' },
        files: 55,
        read: 7,
        older: 0,
      },
      visualSearch: { enabled: false },
    })
    client.setQueryData(
      ['settings', 'search-index', 'live'],
      {
        queued: cachedQueue,
        now: [],
        recent: [],
        throughput: [0],
        perMinute: 0,
      },
      { updatedAt: Date.now() - 1000 }
    )
    render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(SearchIndexing, { canManage: true, saved })
      )
    )
    return screen.getByRole('button', { name: /existing files/i })
  }

  beforeEach(() => {
    localStorage.clear()
    // Hold requests open so we can inspect controls before the reply.
    vi.mocked(fetch).mockImplementation(() => new Promise<Response>(() => {}))
  })

  it.each([
    [48, 0, 'Pause'],
    [0, 48, 'Index existing files'],
  ] as const)(
    'uses the newer count of %i while refreshing a cached count of %i',
    (queued, cached, action) => {
      const toggle = showIndex(queued, 0, cached)
      expect(fetch).not.toHaveBeenCalled()
      fireEvent.click(toggle)
      expect(screen.getByRole('button', { name: action })).toBeTruthy()
      expect(fetch).toHaveBeenCalledWith(
        '/api/settings/search-index/live',
        expect.objectContaining({ method: 'GET' })
      )
    }
  )

  it('remembers both choices and never opens itself when work starts', () => {
    const toggle = showIndex(0)
    expect(toggle.textContent).toContain('Ready to index')
    expect(screen.queryByText('Index existing files')).toBeNull()
    fireEvent.click(toggle)
    expect(screen.getByText('Index existing files')).toBeTruthy()
    cleanup()
    const active = showIndex()
    expect(active.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('Pause')).toBeTruthy()
    fireEvent.click(active)
    cleanup()
    const closed = showIndex(44, 2)
    expect(closed.getAttribute('aria-expanded')).toBe('false')
    expect(closed.textContent).toContain('44 left · 2 failed')
    expect(screen.queryByText('Pause')).toBeNull()
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(fetch).toHaveBeenCalledWith(
      '/api/settings/search-index',
      expect.objectContaining({ method: 'GET' })
    )
  })

  it('still opens and closes when browser storage is blocked', () => {
    const denied = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('blocked')
      })
    try {
      const toggle = showIndex()
      fireEvent.click(toggle)
      expect(toggle.getAttribute('aria-expanded')).toBe('true')
      fireEvent.click(toggle)
      expect(toggle.getAttribute('aria-expanded')).toBe('false')
    } finally {
      denied.mockRestore()
    }
  })
})
