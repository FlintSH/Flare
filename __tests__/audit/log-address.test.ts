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

import type { AuditEventView } from '@/lib/audit/types'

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
/** What the audit API answers to all of them. */
let events: Partial<AuditEventView>[]

beforeEach(() => {
  asked = []
  events = []
  window.history.replaceState(null, '', '/dashboard/audit')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      asked.push(new URL(String(input), 'http://flare.test').searchParams)
      return Response.json({
        events,
        total: events.length,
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

describe('what AI agents did in the audit log', () => {
  const event = (id: string, extra: Partial<AuditEventView> = {}) => ({
    id,
    action: 'file.delete',
    category: 'files',
    outcome: 'success' as const,
    createdAt: '2026-12-20T10:00:00.000Z',
    actorId: 'alex',
    actorName: 'Alex',
    targetType: 'file',
    targetName: `${id}.pdf`,
    via: null,
    details: {},
    ...extra,
  })
  const preset = (name: string) =>
    within(
      screen.getByRole('group', { name: 'Investigation presets' })
    ).getByRole('button', { name })
  const pressed = () =>
    screen
      .getAllByRole('button', { pressed: true })
      .map((button) => button.textContent)

  it('is one of the presets, beside the source the filters offer', async () => {
    show()
    await loaded()
    expect(pressed()).toEqual(['All activity'])
    fireEvent.click(preset('AI agents'))
    expect(window.location.search).toBe('?via=mcp')
    await loaded()
    expect(asked.at(-1)?.get('via')).toBe('mcp')
    expect(pressed()).toEqual(['AI agents'])
    expect(applied()).toEqual(['Source: AI agents'])

    // The same filter, from the form.
    fireEvent.click(preset('All activity'))
    await loaded()
    expect(window.location.search).toBe('')
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Source' }), {
      target: { value: 'mcp' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }))
    await loaded()
    expect(window.location.search).toBe('?via=mcp')
    expect(pressed()).toEqual(['AI agents'])
  })

  it('names the agent beside the person and the tool in the details', async () => {
    events = [
      event('draft', {
        via: 'mcp',
        details: { agent: 'Claude Code', tool: 'delete_files', size: 12 },
      }),
      event('nameless', { via: 'mcp', actorId: null, actorName: null }),
      // Only what came through MCP is an agent's, whatever its details say.
      event('person', { details: { agent: 'Nobody' } }),
    ]
    show()
    await loaded()
    const row = (name: string) =>
      screen.getByText(`${name}.pdf`).closest('details')!
    expect(row('draft').textContent).toContain('Alex via Claude Code')
    expect(row('nameless').textContent).toContain('System via an AI agent')
    expect(row('person').textContent).not.toContain(' via ')

    const tool = within(row('draft')).getByText('Tool')
    expect(tool.nextElementSibling?.textContent).toBe('delete_files')
    // Named above, so the details below don't repeat them.
    const details = within(row('draft')).getByText('Details')
    expect(JSON.parse(details.nextElementSibling!.textContent!)).toEqual({
      size: 12,
    })
    expect(within(row('person')).queryByText('Tool')).toBeNull()
  })

  it('narrows to one agent from its name, counted once with the source it implies', async () => {
    events = ['one', 'two'].map((id) =>
      event(id, { via: 'mcp', details: { agent: 'Claude Code' } })
    )
    show('/dashboard/audit?outcome=success')
    await loaded()
    fireEvent.click(screen.getAllByTitle('Filter by AI agent')[0])
    expect(window.location.search).toBe(
      '?outcome=success&via=mcp&agent=Claude+Code'
    )
    await loaded()
    expect(asked.at(-1)?.get('agent')).toBe('Claude Code')
    expect(applied()).toEqual(['Outcome: Success', 'AI agent: Claude Code'])
    expect(
      screen.getByRole('button', { name: 'Filters (2 active)' })
    ).toBeTruthy()

    fireEvent.click(preset('AI agents'))
    expect(window.location.search).toBe('?via=mcp')
    await loaded()
    expect(applied()).toEqual(['Source: AI agents'])
  })

  it('drops the agent when another source is chosen', async () => {
    show('/dashboard/audit?agent=Claude+Code')
    await loaded()
    expect(applied()).toEqual(['AI agent: Claude Code'])
    expect(asked[0].get('via')).toBe('mcp')
    // Still what AI agents did, narrowed to one of them.
    expect(pressed()).toEqual(['AI agents'])

    fireEvent.click(screen.getByRole('button', { name: 'Filters (1 active)' }))
    const source = screen.getByRole('combobox', {
      name: 'Source',
    }) as HTMLSelectElement
    expect(source.value).toBe('mcp')
    fireEvent.change(source, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }))
    expect(window.location.search).toBe('')
    await loaded()
    expect(asked.at(-1)?.get('agent')).toBeNull()
  })
})
