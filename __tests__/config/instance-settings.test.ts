// @vitest-environment jsdom
import { createElement } from 'react'

import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { InstanceSettings } from '@/components/settings/instance-settings'

import { DEFAULT_CONFIG, type FlareConfig } from '@/lib/config'

import { renderWithQueries } from '../helpers/ui'

const session = vi.hoisted(() => ({ permissions: [] as string[] }))
const address = vi.hoisted(() => ({ section: 'access' }))
const toast = vi.hoisted(() => vi.fn())
vi.mock('@/hooks/use-toast', () => ({ toast }))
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
// The appearance studio loads its own data and plays no part here.
vi.mock('@/components/customization/customization-studio', () => ({
  CustomizationStudio: () => null,
}))
vi.mock('@/components/email/email-settings', () => ({
  EmailSettings: () => null,
}))

// A tab from before an upgrade: the server no longer has the editor's script.
vi.mock('@/components/settings/code-field', () => {
  throw new Error('Failed to fetch dynamically imported module')
})

const SWITCH = 'Allow administration through MCP'
const fetchMock = vi.fn()

function show(
  section: 'access' | 'appearance' | 'storage',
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
  renderWithQueries(
    createElement(InstanceSettings, {
      initialConfig,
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
}
const showMcp = (mcp = { enabled: true, administration: true }) =>
  show('access', (config) => {
    config.settings.general.mcp = mcp
  })
const link = (name: string) =>
  screen.queryByRole('link', { name }) as HTMLAnchorElement | null

const administration = () => screen.queryByRole('switch', { name: SWITCH })
const save = () =>
  act(async () => {
    fireEvent.click(screen.getAllByRole('button', { name: /^Save/ })[0])
  })
/** The settings each PATCH sent. */
const patches = () =>
  fetchMock.mock.calls
    .filter(([, init]) => init?.method === 'PATCH')
    .map(([, init]) => JSON.parse(init.body).settings)

beforeEach(() => {
  session.permissions = ['administrator']
  fetchMock.mockReset()
  toast.mockReset()
  fetchMock.mockResolvedValue(Response.json({ data: {} }))
  vi.stubGlobal('fetch', fetchMock)
})

describe('the administration through MCP switch', () => {
  it('is there only while the MCP server is on', () => {
    showMcp({ enabled: false, administration: true })
    expect(administration()).toBeNull()
    fireEvent.click(
      screen.getByRole('switch', { name: 'Enable the MCP server' })
    )
    expect(administration()).toBeTruthy()
  })

  it('is off, with the reason, for someone who manages access but is not an administrator', () => {
    session.permissions = ['settings.read', 'settings.security']
    showMcp()
    expect((administration() as HTMLButtonElement).disabled).toBe(true)
    expect(
      screen.getByText(/Only an administrator can change this\./)
    ).toBeTruthy()
    // The server switch beside it stays theirs to change.
    expect(
      (
        screen.getByRole('switch', {
          name: 'Enable the MCP server',
        }) as HTMLButtonElement
      ).disabled
    ).toBe(false)
  })

  it('gives an administrator no reason, only the switch', () => {
    showMcp()
    expect((administration() as HTMLButtonElement).disabled).toBe(false)
    expect(screen.queryByText(/Only an administrator/)).toBeNull()
  })

  it('asks before turning a saved grant off, and Cancel keeps it', async () => {
    showMcp()
    fireEvent.click(administration()!)
    const dialog = screen.getByRole('alertdialog')
    expect(dialog.textContent).toContain('Turn off administration through MCP?')
    expect(dialog.textContent).toContain(
      'Saving removes admin permissions from all agent connections and tokens. Turning this back on won’t restore them.'
    )
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(administration()!.getAttribute('aria-checked')).toBe('true')
  })

  it('turns off on confirmation and saves with the other settings', async () => {
    showMcp()
    fireEvent.click(administration()!)
    fireEvent.click(screen.getByRole('button', { name: 'Turn off' }))
    expect(administration()!.getAttribute('aria-checked')).toBe('false')
    expect(fetchMock).not.toHaveBeenCalled()
    await save()
    // Only the field that changed, which the server checks against the
    // administrator permission.
    expect(patches()).toEqual([{ general: { mcp: { administration: false } } }])
  })

  it('turns on without asking', async () => {
    showMcp({ enabled: true, administration: false })
    fireEvent.click(administration()!)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(administration()!.getAttribute('aria-checked')).toBe('true')
    // Off again before saving takes nothing away, so nothing to confirm.
    fireEvent.click(administration()!)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it("shows the server's reason when the save is refused", async () => {
    showMcp({ enabled: true, administration: false })
    fetchMock.mockResolvedValue(
      Response.json(
        { error: 'You do not have permission to change these settings.' },
        { status: 403 }
      )
    )
    fireEvent.click(administration()!)
    await save()
    expect(toast).toHaveBeenCalledWith({
      title: 'Couldn’t save settings',
      description: 'You do not have permission to change these settings.',
      variant: 'destructive',
    })
  })
})

describe('the MCP server card', () => {
  it('links to where an agent is connected once the server is saved on', () => {
    showMcp({ enabled: true, administration: false })
    expect(link('Connect an agent')?.getAttribute('href')).toBe(
      '/dashboard/profile?section=integrations&new=agent#connections'
    )
  })

  it('offers the link only to someone who can open Integrations', () => {
    session.permissions = ['settings.security', 'settings.general']
    showMcp({ enabled: true, administration: false })
    expect(
      screen.getByRole('switch', { name: 'Enable the MCP server' })
    ).toBeTruthy()
    expect(link('Connect an agent')).toBeNull()
    expect(screen.getByText('Read the agents guide')).toBeTruthy()
    cleanup()

    session.permissions = ['settings.security', 'tokens.manage']
    showMcp({ enabled: true, administration: false })
    expect(link('Connect an agent')).not.toBeNull()
  })

  it('has nowhere to send people until the switch is saved', () => {
    showMcp({ enabled: false, administration: false })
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

describe('the custom CSS editor', () => {
  it('is a plain field that saves when its script is gone', async () => {
    show('appearance')
    fireEvent.click(
      screen.getByRole('button', { name: 'Open editor for Custom CSS' })
    )
    fireEvent.change(
      await screen.findByRole('textbox', { name: 'Custom CSS' }),
      { target: { value: 'body { color: red }' } }
    )
    await save()
    expect(patches()).toEqual([
      { advanced: { customCSS: 'body { color: red }' } },
    ])
  })
})
