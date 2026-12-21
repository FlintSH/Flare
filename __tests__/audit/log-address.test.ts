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

import { AuditLog, type AuditPerson } from '@/components/audit/audit-log'

vi.mock('@/lib/auth/client', () => ({
  useSession: () => ({
    status: 'authenticated',
    data: {
      user: {
        id: 'alex',
        sessionId: 'alex-browser',
        permissions: ['audit.read'],
      },
    },
  }),
}))
// The router follows the address, as Next.js does after `replaceState`.
vi.mock('@/lib/router/navigation', () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  useLinkStatus: () => ({ pending: false }),
}))

/** The audit API queries asked for, in order. */
let asked: URLSearchParams[]

beforeEach(() => {
  asked = []
  window.history.replaceState(null, '', '/dashboard/audit')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      asked.push(new URL(String(input), 'http://flare.test').searchParams)
      return Response.json({
        events: [],
        total: 0,
        page: 1,
        limit: 50,
        pages: 1,
        filters: { categories: ['files'], actions: ['file.create'] },
      })
    })
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const log = (initialPerson: AuditPerson | null = null) =>
  createElement(
    QueryClientProvider,
    { client },
    createElement(AuditLog, { initialPerson })
  )
let client: QueryClient
function show(address = '/dashboard/audit') {
  window.history.replaceState(null, '', address)
  client = new QueryClient()
  return render(log())
}
const search = () =>
  screen.getByLabelText('Search activity') as HTMLInputElement
const applied = () =>
  within(screen.getByRole('list', { name: 'Applied filters' }))
    .getAllByRole('listitem')
    .map((item) => item.textContent)
/** Waits for the events of the filters now applied. */
const loaded = () =>
  waitFor(() =>
    expect(screen.getByRole('status').textContent).toContain('matching events')
  )

describe('audit log address', () => {
  it('only offers relevant actions and keeps drafts when Filters closes', async () => {
    show()
    await loaded()
    const toggle = screen.getByRole('button', { name: 'Filters' })
    const apply = () => screen.queryByRole('button', { name: 'Apply filters' })
    const clear = () => screen.queryByRole('button', { name: 'Clear filters' })
    expect(apply()).toBeNull()
    expect(clear()).toBeNull()
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('combobox', { name: 'Outcome' })).toBeNull()
    fireEvent.click(toggle)
    fireEvent.change(screen.getByRole('combobox', { name: 'Outcome' }), {
      target: { value: 'denied' },
    })
    fireEvent.click(toggle)
    expect(window.location.search).toBe('')
    expect(clear()).toBeTruthy()
    apply()!.focus()
    fireEvent.click(apply()!)
    await loaded()
    expect(document.activeElement).toBe(toggle)
    expect(toggle.textContent).toBe('Filters (1 active)')
    expect(applied()).toEqual(['Outcome: Denied'])
    expect(apply()).toBeNull()
    fireEvent.click(clear()!)
    await loaded()
    expect(clear()).toBeNull()
    expect(window.location.search).toBe('')
  })

  it('starts from the filters in the address', async () => {
    show('/dashboard/audit?outcome=denied&actorId=user-7&range=7')
    await loaded()
    expect(applied()).toEqual([
      'Outcome: Denied',
      'Time: last 7 days',
      'Actor ID: user-7',
    ])
    expect(asked[0].get('outcome')).toBe('denied')
    expect(asked[0].get('actorId')).toBe('user-7')
  })

  it('puts applied filters in the address', async () => {
    show()
    await loaded()
    fireEvent.change(search(), { target: { value: 'profile' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }))
    expect(window.location.search).toBe('?q=profile')
    await loaded()
    expect(applied()).toEqual(['Search: profile'])
  })

  it('keeps the applied filters and what is typed when the page is drawn again', async () => {
    const view = show()
    await loaded()
    fireEvent.change(search(), { target: { value: 'profile' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }))
    await loaded()
    const requests = asked.length
    fireEvent.change(search(), { target: { value: 'profile draft' } })

    // A refresh from elsewhere: the server draws the page again for the
    // same address, which now holds the applied filters.
    view.rerender(log())
    view.rerender(log())
    expect(search().value).toBe('profile draft')
    expect(applied()).toEqual(['Search: profile'])
    expect(
      screen.getByText('Apply filters to update the results.')
    ).toBeTruthy()
    // Nothing was read again.
    expect(asked.length).toBe(requests)
  })

  it('starts again from an address with other filters, as a link to someone’s activity has', async () => {
    const view = show()
    await loaded()
    fireEvent.change(search(), { target: { value: 'profile' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }))
    await loaded()
    fireEvent.change(search(), { target: { value: 'profile draft' } })

    window.history.replaceState(null, '', '/dashboard/audit?actorId=user-7')
    view.rerender(log({ id: 'user-7', name: 'Robin' }))
    await waitFor(() => expect(applied()).toEqual(['Person: Robin']))
    expect(search().value).toBe('')
    await waitFor(() => expect(asked.at(-1)?.get('actorId')).toBe('user-7'))
    expect(asked.at(-1)?.get('q')).toBeNull()
  })
})
