// @vitest-environment jsdom
/**
 * The SPA router keeps pages the way Next.js's App Router did for Flare:
 * a refresh or an address written by the page keeps it and what was typed
 * into it, a link keeps the page on screen until the next one is ready, and
 * sessions that change in or outside the page lead where they should.
 */
import { createElement } from 'react'

import type { QueryClient } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fixtures = vi.hoisted(() => {
  const admin = {
    user: {
      id: 'admin-1',
      name: 'Admin',
      email: 'admin@example.test',
      image: null,
      sessionId: 'session-admin',
      roles: [{ id: 'role-admin', name: 'Admin', color: '#000000' }],
      permissions: ['administrator'],
      emailAccessRequired: false,
    },
    expires: '2099-01-01T00:00:00.000Z',
  }
  return {
    admin,
    promoted: {
      ...admin,
      user: {
        ...admin.user,
        roles: [
          ...admin.user.roles,
          { id: 'role-extra', name: 'Extra', color: '#ffffff' },
        ],
      },
    },
    other: {
      ...admin,
      user: {
        ...admin.user,
        id: 'other-1',
        name: 'Other',
        email: 'other@example.test',
        sessionId: 'session-other',
      },
    },
  }
})

const probes = vi.hoisted(() => ({
  mounts: {} as Record<string, number>,
  unmounts: {} as Record<string, number>,
  /** The app's query client, as the pages see it. */
  client: null as QueryClient | null,
}))

/** What the server says: who is signed in, and how its pages read. */
const server = vi.hoisted(() => ({
  session: null as unknown,
  setupComplete: true,
  version: 1,
  delay: 40,
  calls: [] as string[],
}))

vi.mock('@/client/pages/routes', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/client/pages/routes')>()
  const React = await import('react')
  const { useRouter } = await import('@/lib/router/navigation')
  const { default: Link } = await import('@/lib/router/link')
  const { IntentLink } = await import('@/components/shared/intent-link')
  const { useFreshDefaults } = await import('@/hooks/use-fresh-defaults')
  const { useMarkSetupComplete } = await import('@/hooks/use-setup-status')
  const { syncClientSession } = await import('@/lib/auth/client')
  const { useQueryClient } = await import('@tanstack/react-query')
  const h = React.createElement

  // A page with something typed into it, and the ways a page moves on.
  function probe(name: string) {
    return function Probe({ data }: { data?: { marker?: string } | null }) {
      const router = useRouter()
      const [draft, setDraft] = React.useState('initial')
      const defaults = useFreshDefaults()
      const markSetupComplete = useMarkSetupComplete()
      const queryClient = useQueryClient()
      React.useEffect(() => {
        probes.client = queryClient
      }, [queryClient])
      React.useEffect(() => {
        probes.mounts[name] = (probes.mounts[name] ?? 0) + 1
        return () => {
          probes.unmounts[name] = (probes.unmounts[name] ?? 0) + 1
        }
      }, [])
      return h(
        'div',
        { 'data-testid': `page-${name}` },
        h('span', { 'data-testid': 'draft' }, draft),
        h('span', { 'data-testid': 'marker' }, data?.marker ?? ''),
        h('span', { 'data-testid': 'reading' }, String(defaults.reading)),
        h(
          'button',
          { type: 'button', onClick: () => setDraft('edited') },
          'edit'
        ),
        h(
          'button',
          { type: 'button', onClick: () => router.refresh() },
          'refresh'
        ),
        h(
          'button',
          { type: 'button', onClick: defaults.read },
          'read defaults'
        ),
        h(
          'button',
          {
            type: 'button',
            // What setup does once the instance exists: note it, sign in.
            onClick: () => {
              markSetupComplete()
              syncClientSession(fixtures.admin as never)
            },
          },
          'finish setup'
        ),
        h(Link, { href: '/dashboard' }, 'to files'),
        h(Link, { href: '/dashboard/settings' }, 'to settings'),
        h(Link, { href: '/dashboard/upload/' }, 'to upload with a slash'),
        h(Link, { href: '/auth/forgot-password' }, 'to forgot password'),
        h(IntentLink, { href: '/dashboard/settings' }, 'intent to settings')
      )
    }
  }

  return {
    ...actual,
    DashboardShell: ({ children }: { children: React.ReactNode }) =>
      h('div', { 'data-testid': 'shell' }, children),
    DashboardFilesPage: probe('files'),
    DashboardUploadPage: probe('upload'),
    DashboardPastePage: probe('paste'),
    DashboardUrlsPage: probe('urls'),
    DashboardProfilePage: probe('profile'),
    DashboardUsersPage: probe('users'),
    DashboardRolesPage: probe('roles'),
    DashboardAuditPage: probe('audit'),
    DashboardSettingsPage: probe('settings'),
    AuthLoginPage: probe('login'),
    AuthForgotPasswordPage: probe('forgot'),
    SetupPage: probe('setup'),
  }
})

vi.mock('@/components/ui/toaster', () => ({ Toaster: () => null }))
vi.mock('@/components/providers/input-modality', () => ({
  InputModality: () => null,
}))

const SHELL = {
  showFooter: true,
  maxUploadSize: null,
  saved: { visibility: 'PUBLIC' },
  features: { agents: false },
}

const KINDS: Record<string, string> = {
  '/dashboard': 'dashboard',
  '/dashboard/upload': 'upload',
  '/dashboard/profile': 'profile',
  '/dashboard/audit': 'audit',
  '/dashboard/settings': 'settings',
  '/setup': 'setup',
  '/auth/login': 'login',
  '/auth/forgot-password': 'forgot-password',
}

/** The server's answer for a page, as `/_flare/data` and the HTML give it. */
function answer(path: string) {
  const session = server.session as { user?: unknown } | null
  const base = {
    title:
      path === '/auth/forgot-password'
        ? 'Reset your password · Flare'
        : 'Flare',
    setupComplete: server.setupComplete,
    session,
    showFooter: true,
    showShareFooter: true,
  }
  if (path.startsWith('/dashboard')) {
    if (!session?.user) return { ...base, redirectTo: '/auth/login' }
    return {
      ...base,
      dashboard: SHELL,
      page: { kind: KINDS[path], marker: `v${server.version}` },
    }
  }
  return { ...base, page: { kind: KINDS[path], marker: `v${server.version}` } }
}

const realNow = Date.now.bind(Date)
let clock = 0

beforeEach(() => {
  server.session = fixtures.admin
  server.setupComplete = true
  server.version = 1
  server.delay = 40
  server.calls = []
  clock = 0
  for (const key of Object.keys(probes.mounts)) delete probes.mounts[key]
  for (const key of Object.keys(probes.unmounts)) delete probes.unmounts[key]
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clock)
  window.scrollTo = vi.fn() as never
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  })) as never
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input), window.location.origin)
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), {
        headers: { 'content-type': 'application/json' },
      })
    if (url.pathname === '/api/auth/session') return json(server.session)
    if (url.pathname === '/api/setup/check') {
      return json({ completed: server.setupComplete })
    }
    if (url.pathname === '/_flare/data') {
      const path = url.searchParams.get('path') ?? ''
      server.calls.push(`${path}${url.searchParams.get('search') ?? ''}`)
      await new Promise((resolve) => setTimeout(resolve, server.delay))
      return json(answer(path))
    }
    return json({})
  })
})

afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  const { invalidateRouteDataCache } = await import('@/client/bootstrap')
  invalidateRouteDataCache()
})

const settle = (ms = 0) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })

/** Waits out a request to `/_flare/data` and what follows it. */
const loaded = () => settle(server.delay + 40)

async function renderAt(href: string) {
  window.history.replaceState(null, '', href)
  const { App } = await import('@/client/App')
  const { DEFAULT_APPEARANCE } = await import('@/lib/customization/defaults')
  const url = new URL(href, 'http://localhost')
  const bootstrap = {
    ...answer(url.pathname),
    path: url.pathname,
    search: url.search,
    appearance: DEFAULT_APPEARANCE,
    legacyTheme: 'system',
    recovery: false,
  }
  render(createElement(App, { initialBootstrap: bootstrap as never }))
  await settle(20)
}

function shows(name: string) {
  return screen.queryByTestId(`page-${name}`) !== null
}

function skeletons() {
  return document.querySelectorAll('.animate-pulse').length
}

function text(id: string) {
  return screen.getByTestId(id).textContent
}

function click(label: string) {
  return act(async () => {
    fireEvent.click(screen.getByText(label))
    await new Promise((resolve) => setTimeout(resolve, 5))
  })
}

describe('router.refresh()', () => {
  it.each([
    ['/dashboard/settings', 'settings'],
    ['/dashboard/profile', 'profile'],
    ['/dashboard/upload', 'upload'],
    ['/dashboard/audit?actorId=user-2', 'audit'],
    ['/setup?step=email', 'setup'],
  ])(
    'keeps %s and what was typed into it while the page is read again',
    async (href, name) => {
      await renderAt(href)
      await click('edit')
      server.version = 2

      await click('refresh')
      expect(shows(name)).toBe(true)
      expect(skeletons()).toBe(0)
      expect(text('marker')).toBe('v1')

      await loaded()
      expect(probes.mounts[name]).toBe(1)
      expect(probes.unmounts[name] ?? 0).toBe(0)
      expect(text('draft')).toBe('edited')
      expect(text('marker')).toBe('v2')
    }
  )

  it('keeps useFreshDefaults reading until the new defaults are on the page', async () => {
    await renderAt('/dashboard')
    server.version = 2
    await click('read defaults')
    expect(text('reading')).toBe('true')
    expect(text('marker')).toBe('v1')

    await loaded()
    expect(text('reading')).toBe('false')
    expect(text('marker')).toBe('v2')
  })
})

describe('addresses written by the page', () => {
  it.each([
    ['/setup?step=appearance', '/setup?step=email', 'setup'],
    ['/dashboard/audit', '/dashboard/audit?actorId=user-2', 'audit'],
  ])(
    'keeps %s on screen, unread, when it writes %s',
    async (from, to, name) => {
      await renderAt(from)
      await click('edit')
      const calls = server.calls.length

      await act(async () => {
        window.history.replaceState(null, '', to)
        await new Promise((resolve) => setTimeout(resolve, 5))
      })
      await loaded()
      expect(window.location.pathname + window.location.search).toBe(to)
      expect(server.calls.length).toBe(calls)
      expect(probes.unmounts[name] ?? 0).toBe(0)
      expect(text('draft')).toBe('edited')
    }
  )
})

describe('links', () => {
  it('keep the page on screen until the next one has its data', async () => {
    await renderAt('/dashboard')
    await click('to settings')
    expect(shows('files')).toBe(true)
    expect(skeletons()).toBe(0)
    // The address changes with the page, as Next.js wrote it on commit.
    expect(window.location.pathname).toBe('/dashboard')

    await loaded()
    expect(shows('settings')).toBe(true)
    expect(window.location.pathname).toBe('/dashboard/settings')
  })

  it('fetch the page again on a later sign of intent, then swap at once', async () => {
    await renderAt('/dashboard')
    const link = screen.getByText('intent to settings')
    const settingsCalls = () =>
      server.calls.filter((call) => call === '/dashboard/settings').length

    act(() => {
      fireEvent.pointerEnter(link)
    })
    await loaded()
    expect(settingsCalls()).toBe(1)

    // Still fresh: no new request.
    act(() => {
      fireEvent.pointerLeave(link)
      fireEvent.pointerEnter(link)
    })
    await settle(5)
    expect(settingsCalls()).toBe(1)

    // Past the 30 seconds Next.js kept a prefetched page.
    clock = 31_000
    act(() => {
      fireEvent.pointerLeave(link)
      fireEvent.pointerEnter(link)
    })
    await loaded()
    expect(settingsCalls()).toBe(2)

    await click('intent to settings')
    expect(shows('settings')).toBe(true)
    expect(settingsCalls()).toBe(2)
  })

  it('wait for a prefetch on its way instead of asking again', async () => {
    await renderAt('/dashboard')
    fireEvent.pointerEnter(screen.getByText('intent to settings'))
    await click('intent to settings')
    await loaded()
    expect(shows('settings')).toBe(true)
    expect(server.calls).toEqual(['/dashboard/settings'])
  })

  it('leave out a page prefetched before the session changed', async () => {
    await renderAt('/dashboard')
    const link = screen.getByText('intent to settings')
    // Signed out elsewhere for a moment: the answer leads to sign-in.
    server.session = null
    fireEvent.pointerEnter(link)
    await loaded()
    server.session = fixtures.admin
    server.version = 2
    fireEvent.pointerLeave(link)
    fireEvent.pointerEnter(link)
    await loaded()
    expect(server.calls).toHaveLength(2)

    server.session = fixtures.promoted
    server.version = 3
    const { syncClientSession } = await import('@/lib/auth/client')
    await act(async () => syncClientSession(fixtures.promoted as never))
    await click('intent to settings')
    await loaded()
    expect(shows('settings')).toBe(true)
    expect(text('marker')).toBe('v3')
  })

  it('read a page again when they return to it', async () => {
    await renderAt('/dashboard/settings')
    await click('to files')
    await loaded()
    expect(shows('files')).toBe(true)

    clock = 10 * 60_000
    server.version = 2
    const calls = server.calls.length
    await click('to settings')
    await loaded()
    expect(server.calls.slice(calls)).toContain('/dashboard/settings')
    expect(text('marker')).toBe('v2')
  })

  it('replace the history entry when they point at the page on screen', async () => {
    await renderAt('/dashboard')
    const pushState = vi.spyOn(window.history, 'pushState')
    const length = window.history.length

    await click('to files')
    await loaded()
    expect(pushState).not.toHaveBeenCalled()
    expect(window.history.length).toBe(length)
    expect(shows('files')).toBe(true)
  })

  it('open a page without its trailing slash', async () => {
    await renderAt('/dashboard')
    await click('to upload with a slash')
    await loaded()
    expect(window.location.pathname).toBe('/dashboard/upload')
    expect(shows('upload')).toBe(true)
  })
})

describe('Back and Forward', () => {
  it('show the page as it was, without reading it again', async () => {
    await renderAt('/dashboard/settings')
    await click('to files')
    await loaded()
    clock = 10 * 60_000
    const calls = server.calls.length

    await act(async () => {
      window.history.back()
      await new Promise((resolve) => setTimeout(resolve, 5))
    })
    expect(window.location.pathname).toBe('/dashboard/settings')
    expect(shows('settings')).toBe(true)
    expect(skeletons()).toBe(0)
    await loaded()
    expect(server.calls.length).toBe(calls)
  })

  it('read a page again when new roles came in since it was shown', async () => {
    await renderAt('/dashboard/settings')
    await click('to files')
    await loaded()
    server.session = fixtures.promoted
    server.version = 2
    await click('refresh')
    await loaded()
    const calls = server.calls.length

    await act(async () => {
      window.history.back()
      await new Promise((resolve) => setTimeout(resolve, 5))
    })
    await loaded()
    expect(window.location.pathname).toBe('/dashboard/settings')
    expect(server.calls.length).toBe(calls + 1)
    expect(text('marker')).toBe('v2')
  })
})

describe('the route announcer', () => {
  function announced() {
    const host = document.querySelector('flare-route-announcer')
    const region = host?.shadowRoot?.querySelector('[aria-live]')
    return {
      present: region?.getAttribute('role') === 'alert',
      text: region?.textContent ?? null,
    }
  }

  it('reads out the title of the page a link opened, not the first page', async () => {
    server.session = null
    await renderAt('/auth/login')
    expect(announced()).toEqual({ present: true, text: '' })

    await click('to forgot password')
    await loaded()
    expect(shows('forgot')).toBe(true)
    expect(announced()).toEqual({
      present: true,
      text: 'Reset your password · Flare',
    })
  })
})

describe('sessions', () => {
  it('keep the page through new roles for the same account', async () => {
    await renderAt('/dashboard/settings')
    await click('edit')
    server.session = fixtures.promoted

    await click('refresh')
    await loaded()
    expect(probes.unmounts.settings ?? 0).toBe(0)
    expect(text('draft')).toBe('edited')
  })

  // What only an administrator may see, as Settings' indexing details hold.
  const PRIVATE = ['settings', 'search-index', 'live']
  const privateAnswer = { files: ['admin-private-photo.png'] }

  it('forget what no page shows once new roles come in, keeping the page', async () => {
    await renderAt('/dashboard/settings')
    await click('edit')
    probes.client!.setQueryData(PRIVATE, privateAnswer)
    server.session = fixtures.promoted

    await click('refresh')
    await loaded()
    expect(probes.client!.getQueryData(PRIVATE)).toBeUndefined()
    expect(probes.unmounts.settings ?? 0).toBe(0)
    expect(text('draft')).toBe('edited')
  })

  it('read the next page with roles that came in from another tab', async () => {
    await renderAt('/dashboard/settings')
    server.session = fixtures.promoted
    server.version = 2

    const { syncClientSession } = await import('@/lib/auth/client')
    await act(async () => {
      syncClientSession(fixtures.promoted as never)
      await new Promise((resolve) => setTimeout(resolve, 5))
    })
    await click('to files')
    await loaded()
    expect(shows('files')).toBe(true)
    expect(text('marker')).toBe('v2')
  })

  it('forget what one account read once another signs in', async () => {
    await renderAt('/dashboard/settings')
    probes.client!.setQueryData(PRIVATE, privateAnswer)
    server.session = fixtures.other

    const { syncClientSession } = await import('@/lib/auth/client')
    await act(async () => {
      syncClientSession(fixtures.other as never)
      await new Promise((resolve) => setTimeout(resolve, 5))
    })
    await loaded()
    expect(shows('settings')).toBe(true)
    expect(probes.client!.getQueryData(PRIVATE)).toBeUndefined()
  })

  it('forget what an account read once it signs out elsewhere', async () => {
    await renderAt('/dashboard/settings')
    probes.client!.setQueryData(PRIVATE, privateAnswer)
    server.session = null

    await click('to files')
    await loaded()
    await loaded()
    await loaded()
    expect(window.location.pathname).toBe('/auth/login')
    expect(probes.client!.getQueryData(PRIVATE)).toBeUndefined()
  })

  async function finishSetup() {
    server.session = null
    server.setupComplete = false
    await renderAt('/setup')
    await click('edit')
    // The instance now exists and its first account signs in.
    server.setupComplete = true
    server.session = fixtures.admin
    await click('finish setup')
    await loaded()
  }

  it('keep setup on screen, as it was, through its sign-in', async () => {
    await finishSetup()
    expect(shows('setup')).toBe(true)
    expect(probes.unmounts.setup ?? 0).toBe(0)
    expect(text('draft')).toBe('edited')
    expect(probes.client!.getQueryData(['setup-status'])).toEqual({
      completed: true,
    })
  })

  it('open the files page after setup instead of setup again', async () => {
    await finishSetup()
    await click('to files')
    await loaded()
    await settle(50)
    expect(window.location.pathname).toBe('/dashboard')
    expect(shows('files')).toBe(true)
  })

  it('lead to sign-in once a session ended elsewhere', async () => {
    await renderAt('/dashboard/profile')
    server.session = null

    await click('to files')
    await loaded()
    await loaded()
    await loaded()
    expect(window.location.pathname).toBe('/auth/login')
    expect(shows('login')).toBe(true)
  })

  it('never show a page read for one account to another', async () => {
    await renderAt('/dashboard/settings')
    await click('edit')
    server.session = fixtures.other
    server.version = 2

    const { syncClientSession } = await import('@/lib/auth/client')
    await act(async () => {
      syncClientSession(fixtures.other as never)
      await new Promise((resolve) => setTimeout(resolve, 5))
    })
    expect(shows('settings')).toBe(false)

    await loaded()
    expect(shows('settings')).toBe(true)
    expect(text('draft')).toBe('initial')
    expect(text('marker')).toBe('v2')
  })
})
