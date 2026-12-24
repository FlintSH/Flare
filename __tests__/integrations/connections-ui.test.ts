// @vitest-environment jsdom
import { createElement } from 'react'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { IntegrationsPanel } from '@/components/integrations/integrations-panel'
import { NEW_TOKEN_ONLY_REASON } from '@/components/integrations/scope-catalog'
import { shortDate } from '@/components/integrations/shared'
import type { Snapshot, Token } from '@/components/integrations/types'

import { saveBlobAsFile } from '@/lib/client/save-file'
import { UPLOAD_DEFAULTS } from '@/lib/uploads/defaults'

const session = vi.hoisted(() => ({ permissions: [] as string[] }))
vi.mock('@/lib/auth/client', () => ({
  useSession: () => ({
    status: 'authenticated',
    data: {
      user: {
        id: 'alex',
        sessionId: 'alex-browser',
        permissions: session.permissions,
      },
    },
  }),
}))
vi.mock('@/components/shared/image', () => ({
  default: () => null,
  Image: () => null,
}))
const address = vi.hoisted(() => ({ search: '' }))
vi.mock('@/lib/router/navigation', () => ({
  useSearchParams: () => new URLSearchParams(address.search),
  useLinkStatus: () => ({ pending: false }),
}))
vi.mock('@/lib/client/save-file', () => ({ saveBlobAsFile: vi.fn() }))

const MEMBER = [
  'files.upload',
  'files.read',
  'files.share',
  'tokens.manage',
  'webhooks.manage',
  'uploadProfiles.manage',
  'tags.manage',
  'folders.manage',
  'links.read',
  'links.create',
]

const token = (changes: Partial<Token> = {}): Token => ({
  id: 'token-1',
  name: 'Blog script',
  scopes: ['files:upload', 'files:read'],
  profileId: null,
  uploadOptions: null,
  tool: null,
  expiresAt: null,
  revokedAt: null,
  lastUsedAt: null,
  createdAt: '2026-11-01T00:00:00.000Z',
  ...changes,
})

const snapshot = (changes: Partial<Snapshot> = {}): Snapshot => ({
  tokens: [],
  webhooks: [],
  deliveries: [],
  profiles: [{ id: 'blog', name: 'Blog' }],
  mcp: { enabled: false, url: null, administration: false },
  connections: [],
  ...changes,
})

/** The commands the panel sent, in order. */
let commands: Record<string, unknown>[]

/** Answers the panel's reads, and each command with `answer`. */
function serve(data: Snapshot, answer: unknown = { ok: true }) {
  commands = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/integrations')) {
        if (!init?.body) return Response.json(data)
        commands.push(JSON.parse(String(init.body)))
        return Response.json(answer)
      }
      if (url.includes('/api/upload-profiles'))
        return Response.json({
          data: {
            profiles: [
              {
                id: 'blog',
                name: 'Blog',
                options: { visibility: 'PRIVATE' },
              },
            ],
            defaultProfileId: null,
            accountOptions: {},
            effective: UPLOAD_DEFAULTS,
            canShare: true,
          },
        })
      if (url.includes('/api/tags'))
        return Response.json({
          data: [
            { id: 'a', name: 'wip' },
            { id: 'b', name: 'blog' },
          ],
        })
      if (url.includes('/api/profile/upload-token'))
        return Response.json(
          init?.method === 'POST'
            ? { data: { uploadToken: 'ut_replaced_456' } }
            : { data: { uploadToken: 'ut_existing_123' } }
        )
      return Response.json({ data: [] })
    })
  )
}

async function panel(data: Snapshot, answer?: unknown) {
  serve(data, answer)
  render(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(IntegrationsPanel, { embedded: true })
    )
  )
  await screen.findByRole('button', { name: 'New connection' })
  await screen.findByText(
    data.tokens.length || data.connections?.length
      ? (data.tokens[0]?.name ?? /./)
      : 'No connections yet.'
  )
}

const click = async (element: HTMLElement) =>
  act(async () => {
    fireEvent.click(element)
  })
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const kinds = () =>
  within(screen.getByRole('radiogroup', { name: 'What to connect' }))
    .getAllByRole('radio')
    .map((radio) => radio.textContent)

beforeEach(() => {
  session.permissions = MEMBER
  address.search = ''
  Element.prototype.scrollIntoView = () => {}
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('starting a connection', () => {
  it('offers a token and every screenshot tool, and an agent only while the server is on', async () => {
    await panel(snapshot())
    await click(button('New connection'))
    expect(kinds()).toEqual([
      'API token',
      'ShareX',
      'iTake',
      'Flameshot',
      'Spectacle',
      'Bash script',
    ])
    cleanup()

    await panel(
      snapshot({ mcp: { enabled: true, url: null, administration: false } })
    )
    await click(button('New connection'))
    expect(kinds().at(-1)).toBe('AI agent')
  })

  it('keeps the mobile picker and desktop tools in sync when changing kind', async () => {
    await panel(snapshot())
    await click(button('New connection'))
    const picker = () =>
      screen.getByRole<HTMLSelectElement>('combobox', {
        name: 'What to connect',
      })
    expect(picker().value).toBe('token')
    fireEvent.change(picker(), { target: { value: 'flameshot' } })
    expect(
      screen
        .getByRole('radio', { name: 'Flameshot' })
        .getAttribute('aria-checked')
    ).toBe('true')
    expect(button('Download script')).toBeTruthy()
    await click(screen.getByRole('radio', { name: 'iTake' }))
    expect(picker().value).toBe('itake')
    expect(button('Download config')).toBeTruthy()
  })

  it('offers a role that cannot upload only a token', async () => {
    session.permissions = ['tokens.manage']
    await panel(snapshot())
    await click(button('New connection'))
    // One kind is no choice, so no row of kinds is drawn.
    expect(
      screen.queryByRole('radiogroup', { name: 'What to connect' })
    ).toBeNull()
    expect(screen.getByLabelText('Name')).toBeTruthy()
    expect(screen.queryByRole('checkbox', { name: /^Upload files/ })).toBeNull()
  })

  it('starts on the name with Upload files ticked, and asks for a permission when none is ticked', async () => {
    await panel(snapshot())
    await click(button('New connection'))
    const name = screen.getByLabelText('Name')
    expect(document.activeElement).toBe(name)
    const uploadBox = screen.getByRole('checkbox', {
      name: /^Upload files/,
    }) as HTMLInputElement
    expect(uploadBox.checked).toBe(true)
    expect(
      screen.getAllByRole('group', { name: 'Upload settings' }).length
    ).toBeGreaterThan(0)
    fireEvent.change(name, { target: { value: 'Blog script' } })
    await click(uploadBox)
    expect(screen.queryByRole('group', { name: 'Upload settings' })).toBeNull()
    await click(button('Create token'))
    expect(screen.getByRole('alert').textContent).toBe(
      'Choose at least one allowed action.'
    )
    expect(commands).toEqual([])
  })

  it('shows upload settings from the start and sends none unset', async () => {
    await panel(snapshot(), { secret: 'flr_new', secretKind: 'token' })
    await click(button('New connection'))
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Blog script' },
    })
    expect(
      screen.getAllByRole('group', { name: 'Upload settings' }).length
    ).toBeGreaterThan(0)
    const before = Date.now()
    await click(button('Create token'))
    expect(commands).toHaveLength(1)
    const { expiresAt, ...sent } = commands[0]
    expect(sent).toEqual({
      action: 'create-token',
      name: 'Blog script',
      scopes: ['files:upload'],
      profileId: null,
      uploadOptions: null,
    })
    // Ninety days unless another lifetime is picked.
    expect(
      Math.round((Date.parse(String(expiresAt)) - before) / 86_400_000)
    ).toBe(90)
    // The secret takes the form's place, with how to upload with it.
    expect(
      screen.getByRole('heading', { name: 'Save your API token' })
    ).toBeTruthy()
    expect(screen.getByText('flr_new')).toBeTruthy()
    expect(screen.getByText('Upload a file')).toBeTruthy()
  })

  it('connects a screenshot tool under its own name without a token expiry control', async () => {
    await panel(snapshot(), {
      token: token({ id: 'tool-1', name: 'ShareX', tool: 'sharex' }),
      download: {
        filename: 'alex-sharex.sxcu',
        contentType: 'application/json',
        content: '{"Name":"Flare"}',
      },
    })
    await click(button('New connection'))
    await click(screen.getByRole('radio', { name: 'ShareX' }))
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe(
      'ShareX'
    )
    expect(screen.queryByLabelText('Token expires')).toBeNull()
    await click(button('Download config'))
    expect(commands).toEqual([
      {
        action: 'connect-tool',
        tool: 'sharex',
        name: 'ShareX',
        profileId: null,
        uploadOptions: null,
      },
    ])
    const [blob, filename] = vi.mocked(saveBlobAsFile).mock.calls[0]
    expect(filename).toBe('alex-sharex.sxcu')
    expect(blob.type).toBe('application/json')
    expect(await blob.text()).toBe('{"Name":"Flare"}')
    // The dialog closes; there is no secret to copy.
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('sends a tool its own switches', async () => {
    await panel(snapshot(), {
      download: { filename: 'f.sh', contentType: 'text/plain', content: '#' },
    })
    await click(button('New connection'))
    await click(screen.getByRole('radio', { name: 'Flameshot' }))
    await click(
      screen.getByRole('switch', { name: 'Wayland clipboard support' })
    )
    await click(button('Download script'))
    expect(commands[0]).toMatchObject({
      action: 'connect-tool',
      tool: 'flameshot',
      toolOptions: { useWayland: true, useCompositor: false },
    })
  })

  it.each([
    ['token', 'API token'],
    ['tool', 'ShareX'],
    ['flameshot', 'Flameshot'],
    ['itake', 'iTake'],
    ['spectacle', 'Spectacle'],
    ['bash', 'Bash script'],
    ['agent', 'AI agent'],
  ])('opens on what the address asks for: ?new=%s', async (kind, chosen) => {
    address.search = `new=${kind}`
    await panel(
      snapshot({ mcp: { enabled: true, url: null, administration: false } })
    )
    const dialog = await screen.findByRole('dialog', { name: 'New connection' })
    expect(
      within(dialog)
        .getByRole('radio', { name: chosen })
        .getAttribute('aria-checked')
    ).toBe('true')
    await click(
      within(dialog).getByRole('button', {
        name: kind === 'agent' ? 'Close' : 'Cancel',
      })
    )
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(button('New connection'))
    )
  })

  it('copies just the configured MCP link without creating a credential', async () => {
    const url = 'https://files.example.com/api/mcp'
    const writeText = vi
      .fn()
      .mockRejectedValueOnce(new Error('Denied'))
      .mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    await panel(
      snapshot({ mcp: { enabled: true, url, administration: false } })
    )
    await click(button('New connection'))
    await click(screen.getByRole('radio', { name: 'AI agent' }))
    expect(screen.queryByRole('combobox', { name: 'Client' })).toBeNull()
    expect(
      screen.queryByRole('button', { name: 'Use a token instead' })
    ).toBeNull()
    await click(button('Copy link'))
    expect(screen.getByText(url)).toBeTruthy()
    await click(button('Couldn’t copy'))
    expect(writeText).toHaveBeenLastCalledWith(url)
    expect(button('Copied')).toBeTruthy()
    await click(button('Manual setup'))
    expect(button('Use a token instead')).toBeTruthy()
    await click(button('Back'))
    expect(button('Copy link')).toBeTruthy()
    expect(commands).toEqual([])
  })

  it('keeps the compact agent menus in sync with the desktop choices', async () => {
    address.search = 'new=agent'
    await panel(
      snapshot({ mcp: { enabled: true, url: null, administration: false } })
    )
    await click(await screen.findByRole('button', { name: 'Manual setup' }))
    const client = await screen.findByRole('combobox', { name: 'Client' })
    fireEvent.change(client, { target: { value: 'codex' } })
    expect(
      screen.getByRole('radio', { name: 'Codex' }).getAttribute('aria-checked')
    ).toBe('true')
    expect(
      screen.getByRole('dialog').querySelector('pre')?.textContent
    ).toContain('codex mcp add')
    fireEvent.change(
      screen.getByRole('combobox', { name: 'What to connect' }),
      { target: { value: 'token' } }
    )
    expect(screen.queryByRole('combobox', { name: 'Client' })).toBeNull()
    expect(button('Create token')).toBeTruthy()
  })

  it('ignores ?new=agent while the MCP server is off', async () => {
    address.search = 'new=agent'
    await panel(snapshot())
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('opens the new webhook form for ?new=webhook', async () => {
    address.search = 'new=webhook'
    await panel(snapshot())
    const dialog = await screen.findByRole('dialog', { name: 'New webhook' })
    expect(
      within(dialog).getByRole('button', { name: 'Create webhook' })
    ).toBeTruthy()
    await click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(button('New webhook'))
    )
  })
})

describe('the rows', () => {
  it('say what each connection is, when it was used, when it expires and what its uploads get', async () => {
    await panel(
      snapshot({
        tokens: [
          token({
            profileId: 'blog',
            lastUsedAt: '2026-12-01T10:00:00.000Z',
            expiresAt: '2027-02-15T10:00:00.000Z',
          }),
          token({
            id: 'tool-1',
            name: 'Work laptop',
            tool: 'sharex',
            scopes: ['files:upload'],
            uploadOptions: { tagIds: ['a'] },
          }),
        ],
      })
    )
    const rows = within(screen.getByRole('list', { name: 'Connections' }))
    const row = (name: RegExp) => rows.getByRole('button', { name }).textContent
    await screen.findByText('Uploads: Private · Never expires · Unfiled')
    await screen.findByText('Uploads: Public · Never expires · Unfiled · wip')
    expect(row(/^Blog script/)).toBe(
      `Blog scriptAPI tokenUpload files, Read filesUsed ${shortDate('2026-12-01T10:00:00.000Z')}Token expires ${shortDate('2027-02-15T10:00:00.000Z')}Uploads: Private · Never expires · Unfiled`
    )
    expect(row(/^Work laptop/)).toBe(
      'Work laptopShareXNot used yetUploads: Public · Never expires · Unfiled · wip'
    )
  })

  it('show a token revoked earlier quietly, with a way to delete it', async () => {
    await panel(
      snapshot({
        tokens: [
          token({
            id: 'gone',
            name: 'Old script',
            revokedAt: '2026-11-02T00:00:00Z',
          }),
        ],
      })
    )
    expect(screen.getByText('Revoked')).toBeTruthy()
    // It cannot be opened: nothing about it can change.
    expect(screen.queryByRole('button', { name: /^Old script/ })).toBeNull()
    await click(button('Delete Old script'))
    expect(commands).toEqual([{ action: 'delete-token', id: 'gone' }])
    expect(document.activeElement).toBe(button('New connection'))
  })

  it('say when a profile is gone, with the fix one click away', async () => {
    await panel(snapshot({ tokens: [token({ profileId: 'deleted' })] }))
    expect(
      screen.getByText('Its upload profile was deleted, so uploads fail.')
    ).toBeTruthy()
    await click(button('Use the Default'))
    expect(commands).toEqual([
      { action: 'update-token', id: 'token-1', profileId: null },
    ])
    // The fix removes its own button, so the row takes the focus.
    expect(document.activeElement).toBe(button(/^Blog script/))
  })

  it('open a token whose profile is gone on the Default, ready to save', async () => {
    await panel(snapshot({ tokens: [token({ profileId: 'deleted' })] }))
    await click(button(/^Blog script/))
    const dialog = screen.getByRole('dialog', { name: 'Edit connection' })
    expect(
      within(dialog).getByText(
        'Its upload profile was deleted, so uploads fail. Save to upload with the settings below.'
      )
    ).toBeTruthy()
    // Nothing is set, so nothing is said about refusing other settings.
    expect(within(dialog).queryByText(/is refused/)).toBeNull()
    await click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(commands).toEqual([
      { action: 'update-token', id: 'token-1', profileId: null },
    ])
  })

  it('say that agents are off, and where to turn them on only to who can', async () => {
    await panel(snapshot())
    expect(
      screen.getByText(/AI agents are off on this instance\./)
    ).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Turn them on' })).toBeNull()
    cleanup()

    session.permissions = [...MEMBER, 'settings.security']
    await panel(snapshot())
    expect(
      screen.getByRole('link', { name: 'Turn them on' }).getAttribute('href')
    ).toBe('/dashboard/settings?section=access#mcp-server')
    cleanup()

    await panel(
      snapshot({ mcp: { enabled: true, url: null, administration: false } })
    )
    expect(screen.queryByText(/AI agents are off/)).toBeNull()
  })
})

describe('editing a connection', () => {
  const open = async (name: RegExp) => {
    await click(button(name))
    return screen.getByRole('dialog', { name: 'Edit connection' })
  }

  it('saves only what changed, and nothing until something has', async () => {
    await panel(snapshot({ tokens: [token()] }))
    const dialog = await open(/^Blog script/)
    const save = within(dialog).getByRole('button', { name: 'Save' })
    expect((save as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(within(dialog).getByLabelText('Name'), {
      target: { value: 'Renamed' },
    })
    await click(save)
    expect(commands).toEqual([
      { action: 'update-token', id: 'token-1', name: 'Renamed' },
    ])
  })

  it('clears the profile and settings when Upload files is unticked', async () => {
    await panel(
      snapshot({
        tokens: [
          token({
            profileId: 'blog',
            uploadOptions: { visibility: 'PRIVATE' },
          }),
        ],
      })
    )
    const dialog = await open(/^Blog script/)
    await click(within(dialog).getByRole('checkbox', { name: /^Upload files/ }))
    // The settings go with the permission they belong to.
    expect(within(dialog).queryByText('Upload settings')).toBeNull()
    await click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(commands).toEqual([
      {
        action: 'update-token',
        id: 'token-1',
        scopes: ['files:read'],
        profileId: null,
        uploadOptions: null,
      },
    ])
  })

  it('shows administration permissions the token lacks, locked, with why', async () => {
    session.permissions = ['administrator']
    await panel(
      snapshot({
        tokens: [token({ scopes: ['mcp', 'files:read', 'admin:read'] })],
        mcp: { enabled: true, url: null, administration: true },
      })
    )
    const dialog = await open(/^Blog script/)
    const box = (name: string) =>
      within(dialog).getByRole('checkbox', {
        name: new RegExp(`^${name}`),
      }) as HTMLInputElement
    expect(box('View administration').checked).toBe(true)
    expect(box('View administration').disabled).toBe(false)
    const locked = box('Moderate content')
    expect(locked.disabled).toBe(true)
    expect(
      document.getElementById(locked.getAttribute('aria-describedby')!)
        ?.textContent
    ).toBe(NEW_TOKEN_ONLY_REASON)
  })

  it('gives a screenshot tool no permissions to change, and a new file on request', async () => {
    await panel(
      snapshot({
        tokens: [
          token({ name: 'ShareX', tool: 'sharex', scopes: ['files:upload'] }),
        ],
      }),
      {
        download: {
          filename: 'alex-sharex.sxcu',
          contentType: 'application/json',
          content: '{}',
        },
      }
    )
    const dialog = await open(/^ShareX/)
    expect(within(dialog).queryByText('Allowed actions')).toBeNull()
    expect(within(dialog).queryByLabelText('Token expires')).toBeNull()
    expect(within(dialog).getByText('Upload settings')).toBeTruthy()
    await click(within(dialog).getByRole('button', { name: 'Download again' }))
    // Nothing is replaced until it says what stops working.
    expect(commands).toEqual([])
    expect(
      screen.getByText(
        'Makes a new file. The one you downloaded before stops working.'
      )
    ).toBeTruthy()
    await click(button('Download config'))
    expect(commands).toEqual([{ action: 'rotate-token', id: 'token-1' }])
    expect(vi.mocked(saveBlobAsFile).mock.calls[0][1]).toBe('alex-sharex.sxcu')
  })

  it('replaces a token after saying the old one stops, and shows it once', async () => {
    await panel(snapshot({ tokens: [token()] }), {
      secret: 'flr_rotated',
      secretKind: 'token',
    })
    const dialog = await open(/^Blog script/)
    expect(within(dialog).queryByText(/stays the same/i)).toBeNull()
    await click(within(dialog).getByRole('button', { name: 'Replace token' }))
    expect(commands).toEqual([])
    expect(
      screen.getByText('Makes a new token. The one you have now stops working.')
    ).toBeTruthy()
    await click(button('Replace token'))
    expect(commands).toEqual([{ action: 'rotate-token', id: 'token-1' }])
    expect(screen.getByText('flr_rotated')).toBeTruthy()
  })

  it('asks before it deletes a connection and returns focus to New connection', async () => {
    await panel(snapshot({ tokens: [token()] }))
    const dialog = await open(/^Blog script/)
    await click(within(dialog).getByRole('button', { name: 'Delete' }))
    expect(commands).toEqual([])
    const ask = screen.getByRole('alertdialog', { name: 'Delete Blog script?' })
    await click(within(ask).getByRole('button', { name: 'Delete' }))
    expect(commands).toEqual([{ action: 'delete-token', id: 'token-1' }])
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(button('New connection'))
    )
  })

  it('keeps an empty uploadOptions object intact on open and rename', async () => {
    await panel(snapshot({ tokens: [token({ uploadOptions: {} })] }))
    const dialog = await open(/^Blog script/)
    const save = within(dialog).getByRole('button', {
      name: 'Save',
    }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    expect(within(dialog).queryByText(/is refused/)).toBeNull()
    fireEvent.change(within(dialog).getByLabelText('Name'), {
      target: { value: 'Renamed' },
    })
    expect(save.disabled).toBe(false)
    await click(save)
    expect(commands).toEqual([
      { action: 'update-token', id: 'token-1', name: 'Renamed' },
    ])
  })

  it('names a bound profile for roles without uploadProfiles.manage and lets them unbind it', async () => {
    session.permissions = ['files.upload', 'files.read', 'tokens.manage']
    await panel(snapshot({ tokens: [token({ profileId: 'blog' })] }))
    expect(screen.getByText('Uploads: Blog profile')).toBeTruthy()
    const dialog = await open(/^Blog script/)
    expect(within(dialog).getByText('Blog profile')).toBeTruthy()
    await click(within(dialog).getByRole('button', { name: 'Use the Default' }))
    await click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(commands).toEqual([
      { action: 'update-token', id: 'token-1', profileId: null },
    ])
  })
})

describe('dirty-close guard and one-time secret dialogs', () => {
  const escape = (target: HTMLElement) =>
    act(async () => {
      fireEvent.keyDown(target, { key: 'Escape' })
    })

  it('blocks Escape when New connection has unsaved changes, and closes on Cancel', async () => {
    await panel(snapshot())
    await click(button('New connection'))
    let dialog = screen.getByRole('dialog', { name: 'New connection' })
    await escape(dialog)
    expect(screen.queryByRole('dialog')).toBeNull()

    await click(button('New connection'))
    dialog = screen.getByRole('dialog', { name: 'New connection' })
    fireEvent.change(within(dialog).getByLabelText('Name'), {
      target: { value: 'Unsaved name' },
    })
    await escape(dialog)
    expect(screen.getByRole('dialog', { name: 'New connection' })).toBeTruthy()
    await click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('blocks Escape on unsaved Edit connection, steps back from Replace token, and keeps the secret dialog open until Done', async () => {
    await panel(snapshot({ tokens: [token()] }), {
      secret: 'flr_once',
      secretKind: 'token',
    })
    await click(button(/^Blog script/))
    let dialog = screen.getByRole('dialog', { name: 'Edit connection' })
    // Clean form closes on Escape.
    await escape(dialog)
    expect(screen.queryByRole('dialog')).toBeNull()

    await click(button(/^Blog script/))
    dialog = screen.getByRole('dialog', { name: 'Edit connection' })
    // Inline confirm steps back to the form on Escape.
    await click(within(dialog).getByRole('button', { name: 'Replace token' }))
    expect(screen.getByRole('heading', { name: 'Replace token' })).toBeTruthy()
    await escape(dialog)
    expect(
      screen.getByRole('heading', { name: 'Edit connection' })
    ).toBeTruthy()

    // Unsaved changes block Escape.
    fireEvent.change(within(dialog).getByLabelText('Name'), {
      target: { value: 'Edited' },
    })
    await escape(dialog)
    expect(screen.getByRole('dialog', { name: 'Edit connection' })).toBeTruthy()

    // Replacing reveals the one-time secret: Escape and X do not close it, Done does.
    await click(within(dialog).getByRole('button', { name: 'Replace token' }))
    await click(within(dialog).getByRole('button', { name: 'Replace token' }))
    expect(
      screen.getByRole('heading', { name: 'Save your API token' })
    ).toBeTruthy()
    expect(within(dialog).queryByRole('button', { name: 'Close' })).toBeNull()
    await escape(dialog)
    expect(screen.getByText('flr_once')).toBeTruthy()
    await click(within(dialog).getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps an agent token one-time setup readable if MCP turns off', async () => {
    let mcpEnabled = true
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.includes('/api/integrations')) {
          if (!init?.body)
            return Response.json(
              snapshot({
                mcp: { enabled: mcpEnabled, url: null, administration: false },
              })
            )
          mcpEnabled = false
          return Response.json({ secret: 'flr_agent_once' })
        }
        return Response.json({ data: [] })
      })
    )
    const client = new QueryClient()
    render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(IntegrationsPanel, { embedded: true })
      )
    )
    await screen.findByText('No connections yet.')
    await click(button('New connection'))
    await click(screen.getByRole('radio', { name: 'AI agent' }))
    await click(button('Manual setup'))
    await click(screen.getByRole('radio', { name: 'Claude Code' }))
    await click(button('Use a token instead'))
    await click(button('Create token'))
    // The refresh triggered after creation returns mcp.enabled: false; the
    // setup and its secret must remain readable on screen.
    await screen.findByRole('heading', { name: 'Connect Claude Code' })
    expect(screen.getByText(/flr_agent_once/)).toBeTruthy()
  })
})

describe('older setups', () => {
  it('stays closed until expanded, loads the upload token, and asks before replacing it', async () => {
    await panel(snapshot())
    expect(screen.queryByLabelText('Account upload token')).toBeNull()
    await click(button('Older setups'))
    const field = (await screen.findByLabelText(
      'Account upload token'
    )) as HTMLInputElement
    await vi.waitFor(() => expect(field.value).toBe('ut_existing_123'))
    await click(button('Replace token'))
    const ask = screen.getByRole('alertdialog', {
      name: 'Replace your upload token?',
    })
    await click(within(ask).getByRole('button', { name: 'Replace token' }))
    await vi.waitFor(() => expect(field.value).toBe('ut_replaced_456'))
  })
})

describe('webhooks', () => {
  const hook = {
    id: 'hook-1',
    name: 'Build server',
    url: 'https://ci.example.test/flare',
    enabled: true,
  }

  it('change name and address from the row, and nothing else', async () => {
    await panel(snapshot({ webhooks: [hook] }))
    await click(button(/^Build server/))
    const dialog = screen.getByRole('dialog', { name: 'Edit webhook' })
    const save = within(dialog).getByRole('button', { name: 'Save' })
    expect((save as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(within(dialog).getByLabelText('Receiver URL'), {
      target: { value: 'https://ci.example.test/hooks' },
    })
    await click(save)
    expect(commands).toEqual([
      {
        action: 'update-webhook',
        id: 'hook-1',
        url: 'https://ci.example.test/hooks',
      },
    ])
  })

  it('replace the signing secret after saying what happens, and show it once', async () => {
    await panel(snapshot({ webhooks: [hook] }), {
      secret: 'whsec_new',
      secretKind: 'webhook',
    })
    await click(button(/^Build server/))
    await click(button('Replace secret'))
    expect(commands).toEqual([])
    await click(button('Replace secret'))
    expect(commands).toEqual([
      { action: 'rotate-webhook-secret', id: 'hook-1' },
    ])
    expect(
      screen.getByRole('heading', { name: 'Save your signing secret' })
    ).toBeTruthy()
    expect(screen.getByText('whsec_new')).toBeTruthy()
  })

  it('offer Retry for failed deliveries of enabled webhooks, and not for paused ones', async () => {
    await panel(
      snapshot({
        webhooks: [
          hook,
          {
            id: 'hook-paused',
            name: 'Paused server',
            url: 'https://paused.example.test/flare',
            enabled: false,
          },
        ],
        deliveries: [
          {
            id: 'del-live',
            eventId: 'evt-1',
            webhookId: 'hook-1',
            status: 'failed',
            attempts: 5,
            lastError: 'Connection refused',
            createdAt: '2026-12-01T10:00:00.000Z',
            availableAt: '2026-12-01T10:00:00.000Z',
          },
          {
            id: 'del-paused',
            eventId: 'evt-2',
            webhookId: 'hook-paused',
            status: 'failed',
            attempts: 5,
            lastError: 'Connection refused',
            createdAt: '2026-12-01T10:00:00.000Z',
            availableAt: '2026-12-01T10:00:00.000Z',
          },
        ],
      })
    )
    // Both mobile list and desktop table render one Retry button for the live
    // webhook and none for the paused one.
    const table = screen.getByRole('table', { name: 'Deliveries' })
    const retries = within(table).getAllByRole('button', { name: 'Retry' })
    expect(retries).toHaveLength(1)
    await click(retries[0])
    expect(commands).toEqual([{ action: 'retry-delivery', id: 'del-live' }])
  })

  it('ask before deleting, and keep pause and test on the row', async () => {
    await panel(snapshot({ webhooks: [hook] }))
    await click(button('Send test'))
    await click(button('Pause'))
    expect(commands).toEqual([
      { action: 'test-webhook', id: 'hook-1' },
      { action: 'toggle-webhook', id: 'hook-1', enabled: false },
    ])
    await click(button(/^Build server/))
    await click(button('Delete'))
    expect(commands).toHaveLength(2)
    const ask = screen.getByRole('alertdialog', {
      name: 'Delete Build server?',
    })
    await click(within(ask).getByRole('button', { name: 'Delete' }))
    expect(commands.at(-1)).toEqual({ action: 'delete-webhook', id: 'hook-1' })
  })
})
