// @vitest-environment jsdom
import { createElement } from 'react'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ProfileSessions } from '@/components/profile/security/profile-sessions'

const mocks = vi.hoisted(() => ({ toast: vi.fn(), signOut: vi.fn() }))
vi.mock('@/lib/auth/client', () => ({
  useSession: () => ({
    status: 'authenticated',
    data: { user: { id: 'u1', name: 'Ada', sessionId: 'here' } },
  }),
  signOut: mocks.signOut,
}))
vi.mock('@/hooks/use-toast', () => ({
  toast: mocks.toast,
  useToast: () => ({ toast: mocks.toast }),
}))

const CHROME =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36'
const SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1'
const FIREFOX =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0'
const row = (id: string, userAgent: string) => ({
  id,
  createdAt: '2026-12-01T10:00:00.000Z',
  lastSeenAt: '2026-12-09T10:00:00.000Z',
  expiresAt: '2026-12-31T10:00:00.000Z',
  authMethod: 'credentials',
  ipAddress: '192.0.2.10',
  userAgent,
  current: id === 'here',
})

const attempt = (index: number) => ({
  id: `attempt-${index}`,
  createdAt: new Date(Date.UTC(2026, 11, 9, 10, 0) - index * 3_600_000),
  authMethod: 'credentials',
  outcome: index % 4 === 3 ? 'failure' : 'success',
  ipAddress: `198.51.100.${index}`,
  userAgent: CHROME,
})

/** Sign-in attempts the account has, newest first, and each history read. */
let attempts: ReturnType<typeof attempt>[]
let reads: string[]
/** The account's live sessions, and every write sent, as `METHOD path`. */
let live: ReturnType<typeof row>[]
let writes: string[]
/** What the next write answers instead of succeeding. */
let refuse: Response | null

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

beforeEach(() => {
  vi.clearAllMocks()
  writes = []
  refuse = null
  live = [row('here', CHROME), row('phone', SAFARI), row('desk', FIREFOX)]
  attempts = []
  reads = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      if (path.startsWith('/api/profile/login-history')) {
        // Pages of 25, as the server sends them.
        const query = new URL(path, 'https://flare.example').searchParams
        reads.push(query.toString())
        const from = Number(query.get('cursor') ?? 0)
        const wanted = attempts.filter(
          (row) =>
            query.get('outcome') === 'all' ||
            row.outcome === query.get('outcome')
        )
        return json({
          attempts: wanted.slice(from, from + 25),
          nextCursor: wanted.length > from + 25 ? String(from + 25) : null,
        })
      }
      if (init?.method !== 'DELETE') return json({ sessions: live })
      writes.push(`DELETE ${path}`)
      if (refuse) return refuse
      const before = live.length
      if (path === '/api/profile/sessions?except=current')
        live = live.filter((session) => session.current)
      else live = live.filter((session) => !path.endsWith(`/${session.id}`))
      return json({ revokedCount: before - live.length, signedOut: false })
    })
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function open() {
  render(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(ProfileSessions)
    )
  )
  await screen.findByText('This browser')
  return document.getElementById('active-sessions')!
}
/** Each session's name with the buttons on its row. */
const rows = (card: HTMLElement) =>
  [...card.querySelectorAll('.rounded-xl.border')].map((node) => [
    node.querySelector('svg + span')?.textContent,
    ...within(node as HTMLElement)
      .queryAllByRole('button')
      .map((button) => button.textContent),
  ])

describe('active sessions', () => {
  it('signs out every other session with one button and keeps this one', async () => {
    const card = await open()
    expect(rows(card)).toEqual([
      // This browser signs out with the page's Sign out button.
      ['Chrome on Linux'],
      ['Safari on iOS', 'Sign out'],
      ['Firefox on Windows', 'Sign out'],
    ])
    expect(screen.queryByText(/Revoke/)).toBeNull()

    fireEvent.click(
      screen.getByRole('button', { name: 'Sign out everywhere else' })
    )
    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith({
        title: 'Signed out 2 other sessions',
      })
    )
    expect(writes).toEqual(['DELETE /api/profile/sessions?except=current'])
    expect(rows(card)).toEqual([['Chrome on Linux']])
    // Nothing else is signed in, so there is nothing left to offer, and
    // focus has somewhere to be once its button is gone.
    expect(
      screen.queryByRole('button', { name: 'Sign out everywhere else' })
    ).toBeNull()
    expect(document.activeElement).toBe(card)
    expect(mocks.signOut).not.toHaveBeenCalled()
    // No dialog stands between the button and the result.
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('signs out one other session from its row', async () => {
    const card = await open()
    fireEvent.click(
      within(card).getAllByRole('button', { name: 'Sign out' })[0]
    )
    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith({
        title: 'Signed out Safari on iOS',
      })
    )
    expect(writes).toEqual(['DELETE /api/profile/sessions/phone'])
    expect(rows(card)).toEqual([
      ['Chrome on Linux'],
      ['Firefox on Windows', 'Sign out'],
    ])
    expect(
      screen.getByRole('button', { name: 'Sign out everywhere else' })
    ).toBeTruthy()

    live = [row('here', CHROME), row('desk', FIREFOX)]
    fireEvent.click(
      screen.getByRole('button', { name: 'Sign out everywhere else' })
    )
    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith({
        title: 'Signed out 1 other session',
      })
    )
  })

  it('offers nothing to sign out when this is the only session', async () => {
    live = [row('here', CHROME)]
    const card = await open()
    expect(
      within(card)
        .getAllByRole('button')
        .map((b) => b.textContent)
    ).toEqual(['Refresh'])
  })

  it('says why signing out failed and shows the sessions as they are', async () => {
    const card = await open()
    refuse = json(
      { error: 'Too many security attempts. Try again in 15 minutes.' },
      429
    )
    fireEvent.click(
      screen.getByRole('button', { name: 'Sign out everywhere else' })
    )
    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith({
        title: 'Couldn’t sign out',
        description: 'Too many security attempts. Try again in 15 minutes.',
        variant: 'destructive',
      })
    )
    expect(rows(card)).toHaveLength(3)
    await waitFor(() =>
      expect(
        (
          screen.getByRole('button', {
            name: 'Sign out everywhere else',
          }) as HTMLButtonElement
        ).disabled
      ).toBe(false)
    )
  })

  it('signs this browser out too if the server says its session ended', async () => {
    await open()
    refuse = json({ revokedCount: 1, signedOut: true })
    fireEvent.click(screen.getAllByRole('button', { name: 'Sign out' })[0])
    await waitFor(() =>
      expect(mocks.signOut).toHaveBeenCalledWith({
        callbackUrl: '/auth/login?local=1',
      })
    )
  })
})

describe('login history', () => {
  const shown = () =>
    document.querySelectorAll('#login-history .rounded-xl.border').length
  const more = () =>
    screen.queryByRole('button', { name: 'Load more attempts' })

  it('shows the newest five, and more a page at a time when asked', async () => {
    attempts = Array.from({ length: 40 }, (_, index) => attempt(index))
    await open()
    await waitFor(() => expect(shown()).toBe(5))
    expect(screen.getByText(/198\.51\.100\.0$/)).toBeTruthy()
    expect(screen.queryByText(/198\.51\.100\.5$/)).toBeNull()
    expect(reads).toEqual(['outcome=all'])

    // The rest of the first page was already read.
    fireEvent.click(more()!)
    await waitFor(() => expect(shown()).toBe(25))
    expect(reads).toEqual(['outcome=all'])
    // Then each press reads another page.
    fireEvent.click(more()!)
    await waitFor(() => expect(shown()).toBe(40))
    expect(reads).toEqual(['outcome=all', 'outcome=all&cursor=25'])
    expect(more()).toBeNull()
  })

  it('has no button when everything fits', async () => {
    attempts = Array.from({ length: 5 }, (_, index) => attempt(index))
    await open()
    await waitFor(() => expect(shown()).toBe(5))
    expect(more()).toBeNull()
  })
})
