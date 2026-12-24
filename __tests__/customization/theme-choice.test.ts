// @vitest-environment jsdom
import { type ComponentProps, createElement } from 'react'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { ThemeProvider } from 'next-themes'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AppearanceProvider } from '@/components/customization/appearance-provider'
import { UserNav } from '@/components/dashboard/user-nav'
import { ThemeChoice } from '@/components/theme/theme-choice'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

import { DEFAULT_APPEARANCE } from '@/lib/customization/defaults'

const mocks = vi.hoisted(() => ({
  permissions: ['appearance.personal'] as string[],
  toast: vi.fn(),
}))
vi.mock('@/lib/auth/client', () => ({
  useSession: () => ({
    status: 'authenticated',
    data: {
      user: {
        id: 'u1',
        sessionId: 's1',
        name: 'Ada',
        email: 'ada@example.test',
        permissions: mocks.permissions,
      },
    },
  }),
  signOut: async () => {},
}))
vi.mock('@/lib/router/navigation', () => ({
  usePathname: () => '/dashboard',
  useRouter: () => ({ push: () => {}, prefetch: () => {} }),
  useLinkStatus: () => ({ pending: false }),
}))
vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: mocks.toast }),
}))

const PREFERENCES = '/api/customization/preferences'
const KEY = ['appearance-preference', 'u1', 's1', PREFERENCES]

/** What the account has saved, and every write that was sent, in order. */
let saved: string
let writes: string[]
/** How many times the saved theme was read. */
let reads: number
/** Set to hold a write until the test lets it answer. */
let hold: ((mode: string) => Promise<Response | void>) | null
/** Set to hold a read, or to answer it another way. */
let holdRead: (() => Promise<Response | void>) | null
let client: QueryClient

const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

beforeEach(() => {
  saved = 'inherit'
  writes = []
  reads = 0
  hold = null
  holdRead = null
  mocks.permissions = ['appearance.personal']
  mocks.toast.mockClear()
  client = new QueryClient()
  localStorage.clear()
  // The theme provider asks what the system prefers.
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addListener() {},
    removeListener() {},
  }))
  // Radix measures the menu it places.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      expect(path).toBe(PREFERENCES)
      if (init?.method !== 'PATCH') {
        reads++
        return (await holdRead?.()) ?? answer({ data: { themeMode: saved } })
      }
      const { themeMode } = JSON.parse(String(init.body))
      writes.push(themeMode)
      const held = await hold?.(themeMode)
      if (held) return held
      saved = themeMode
      return answer({ data: { themeMode } })
    })
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** The menu as the app holds it: on a page themed in the instance's mode. */
function openMenu(instance: 'system' | 'light' | 'dark' = 'dark') {
  const appearance = {
    appearance: DEFAULT_APPEARANCE,
    legacyTheme: instance,
  } as ComponentProps<typeof AppearanceProvider>
  render(
    createElement(
      ThemeProvider,
      { attribute: 'class', defaultTheme: instance, enableSystem: true },
      createElement(
        QueryClientProvider,
        { client },
        createElement(
          AppearanceProvider,
          appearance,
          createElement(
            DropdownMenu,
            { open: true, modal: false },
            createElement(DropdownMenuTrigger, null, 'Account'),
            createElement(
              DropdownMenuContent,
              null,
              createElement(DropdownMenuItem, null, 'Profile'),
              createElement(ThemeChoice),
              createElement(DropdownMenuItem, null, 'Sign out')
            )
          )
        )
      )
    )
  )
}
const choice = (name: string) => screen.getByRole('menuitemradio', { name })
const checked = () =>
  screen
    .getAllByRole('menuitemradio')
    .filter((item) => item.getAttribute('aria-checked') === 'true')
    .map((item) => item.textContent)
const themed = () =>
  (client.getQueryData(KEY) as { data?: { themeMode?: string } } | undefined)
    ?.data?.themeMode

/** The mode the page itself is in. */
const page = () =>
  ['light', 'dark'].filter((mode) =>
    document.documentElement.classList.contains(mode)
  )

describe('the theme row of the account menu', () => {
  it('offers System, Light and Dark, with the saved one chosen', async () => {
    saved = 'system'
    openMenu()
    expect(
      screen.getAllByRole('menuitemradio').map((item) => item.textContent)
    ).toEqual(['System', 'Light', 'Dark'])
    expect(screen.getByRole('group', { name: 'Theme' })).toBeTruthy()
    await waitFor(() => expect(checked()).toEqual(['System']))
    expect(writes).toEqual([])
  })

  it.each([
    ['system', 'System'],
    ['light', 'Light'],
    ['dark', 'Dark'],
  ] as const)(
    'marks the instance’s mode, %s, for an account that has never chosen',
    async (instance, label) => {
      openMenu(instance)
      await waitFor(() => expect(reads).toBe(1))
      // Nothing of its own is saved, and nothing is written to show it.
      expect(themed()).toBe('inherit')
      await waitFor(() => expect(checked()).toEqual([label]))
      expect(writes).toEqual([])
    }
  )

  it('marks the account’s own choice over the instance’s mode', async () => {
    saved = 'light'
    openMenu('dark')
    await waitFor(() => expect(checked()).toEqual(['Light']))
    await waitFor(() => expect(page()).toEqual(['light']))
  })

  it('applies a choice at once, saves it, and keeps the menu open', async () => {
    openMenu()
    await waitFor(() => expect(reads).toBe(1))
    expect(checked()).toEqual(['Dark'])
    let finish = () => {}
    hold = () => new Promise<void>((resolve) => (finish = resolve))

    fireEvent.click(choice('Light'))
    // The page is themed from this answer before the server has replied.
    await waitFor(() => expect(themed()).toBe('light'))
    expect(checked()).toEqual(['Light'])
    await waitFor(() => expect(page()).toEqual(['light']))
    expect(saved).toBe('inherit')
    expect(writes).toEqual(['light'])
    expect(screen.getByRole('menu')).toBeTruthy()

    await act(async () => finish())
    await waitFor(() => expect(saved).toBe('light'))
    expect(checked()).toEqual(['Light'])
    expect(mocks.toast).not.toHaveBeenCalled()
  })

  it('writes quick choices in order and lets only the last one answer', async () => {
    openMenu('system')
    await waitFor(() => expect(reads).toBe(1))
    expect(checked()).toEqual(['System'])
    const waiting: ((response?: Response) => void)[] = []
    hold = () =>
      new Promise<Response | void>((resolve) => waiting.push(resolve))

    fireEvent.click(choice('Light'))
    await waitFor(() => expect(themed()).toBe('light'))
    fireEvent.click(choice('Dark'))
    await waitFor(() => expect(themed()).toBe('dark'))
    // The second write waits for the first.
    expect(writes).toEqual(['light'])

    // The first fails late: the newer choice stands and nothing is reported.
    await act(async () =>
      waiting[0](answer({ error: 'Preferences could not be saved.' }, 500))
    )
    await waitFor(() => expect(writes).toEqual(['light', 'dark']))
    expect(themed()).toBe('dark')
    expect(mocks.toast).not.toHaveBeenCalled()

    await act(async () => waiting[1]())
    await waitFor(() => expect(saved).toBe('dark'))
    expect(checked()).toEqual(['Dark'])
  })

  it('says so and puts the saved theme back at once when a choice is refused', async () => {
    saved = 'light'
    openMenu()
    await waitFor(() => expect(checked()).toEqual(['Light']))
    hold = async () =>
      answer({ error: 'You do not have permission to do that.' }, 403)
    // Reading the saved theme again never answers: nothing waits for it.
    holdRead = () => new Promise(() => {})

    fireEvent.click(choice('Dark'))
    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith({
        title: 'Couldn’t switch theme',
        description: 'You do not have permission to do that.',
        variant: 'destructive',
      })
    )
    expect(themed()).toBe('light')
    await waitFor(() => expect(checked()).toEqual(['Light']))
    await waitFor(() => expect(page()).toEqual(['light']))
    expect(saved).toBe('light')
    expect(reads).toBe(2)
  })

  it('goes back to the instance’s mode when nothing had been chosen', async () => {
    openMenu('dark')
    await waitFor(() => expect(reads).toBe(1))
    hold = async () => answer({ error: 'Preferences could not be saved.' }, 500)
    holdRead = () => new Promise(() => {})

    fireEvent.click(choice('Light'))
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(1))
    expect(themed()).toBe('inherit')
    await waitFor(() => expect(checked()).toEqual(['Dark']))
    await waitFor(() => expect(page()).toEqual(['dark']))
  })

  it('goes back to the last choice that was saved, not the one before it', async () => {
    openMenu('system')
    await waitFor(() => expect(reads).toBe(1))
    const waiting: ((response?: Response) => void)[] = []
    hold = () =>
      new Promise<Response | void>((resolve) => waiting.push(resolve))
    holdRead = () => new Promise(() => {})

    fireEvent.click(choice('Light'))
    await waitFor(() => expect(writes).toEqual(['light']))
    fireEvent.click(choice('Dark'))
    await act(async () => waiting[0]())
    await waitFor(() => expect(writes).toEqual(['light', 'dark']))
    expect(checked()).toEqual(['Dark'])

    await act(async () =>
      waiting[1](answer({ error: 'Preferences could not be saved.' }, 500))
    )
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(1))
    expect(themed()).toBe('light')
    await waitFor(() => expect(checked()).toEqual(['Light']))
  })

  it('goes back to the saved theme when two quick choices both fail', async () => {
    saved = 'dark'
    openMenu('system')
    await waitFor(() => expect(checked()).toEqual(['Dark']))
    const waiting: ((response?: Response) => void)[] = []
    hold = () =>
      new Promise<Response | void>((resolve) => waiting.push(resolve))
    holdRead = () => new Promise(() => {})
    const refused = () =>
      answer({ error: 'Preferences could not be saved.' }, 500)

    fireEvent.click(choice('Light'))
    await waitFor(() => expect(writes).toEqual(['light']))
    fireEvent.click(choice('System'))
    await waitFor(() => expect(themed()).toBe('system'))
    await act(async () => waiting[0](refused()))
    await waitFor(() => expect(writes).toEqual(['light', 'system']))
    await act(async () => waiting[1](refused()))
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(1))
    expect(themed()).toBe('dark')
    await waitFor(() => expect(checked()).toEqual(['Dark']))
  })

  it('follows the instance again when the saved theme was never read', async () => {
    holdRead = async () => answer({ error: 'Unavailable.' }, 500)
    openMenu('dark')
    await waitFor(() => expect(reads).toBe(1))
    expect(checked()).toEqual(['Dark'])
    hold = async () => answer({ error: 'Unavailable.' }, 500)

    fireEvent.click(choice('Light'))
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(checked()).toEqual(['Dark']))
    expect(themed()).toBeUndefined()
    await waitFor(() => expect(page()).toEqual(['dark']))
  })

  it('moves along the row with Left and Right, without choosing', async () => {
    openMenu('system')
    await waitFor(() => expect(checked()).toEqual(['System']))
    const focused = () => document.activeElement?.textContent
    const press = (key: string) =>
      fireEvent.keyDown(document.activeElement!, { key })

    act(() => choice('System').focus())
    press('ArrowRight')
    expect(focused()).toBe('Light')
    press('ArrowRight')
    press('ArrowRight')
    expect(focused()).toBe('Dark')
    press('ArrowLeft')
    expect(focused()).toBe('Light')
    expect(writes).toEqual([])
  })
})

describe('the account menu', () => {
  function open() {
    render(
      createElement(QueryClientProvider, { client }, createElement(UserNav))
    )
    fireEvent.keyDown(screen.getByRole('button', { name: 'Account menu' }), {
      key: 'Enter',
    })
    return [...document.querySelectorAll('[role^="menuitem"]')].map((item) =>
      item.textContent?.replace(/Ctrl K|⌘K/, '')
    )
  }

  it('holds the theme between Profile and Sign out', () => {
    expect(open()).toEqual([
      'Search',
      'Profile',
      'System',
      'Light',
      'Dark',
      'Sign out',
    ])
  })

  it('leaves the theme out for accounts that may not choose one', () => {
    mocks.permissions = []
    expect(open()).toEqual(['Search', 'Profile', 'Sign out'])
    expect(screen.queryByRole('group', { name: 'Theme' })).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })
})
