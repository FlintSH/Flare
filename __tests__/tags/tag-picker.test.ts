// @vitest-environment jsdom
import { type ReactNode, createElement, useState } from 'react'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TagPicker } from '@/components/tags/tag-picker'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'

import { useTags } from '@/hooks/use-tags'

const harness = vi.hoisted(() => ({ permissions: [] as string[] }))

vi.mock('@/lib/auth/client', () => ({
  useSession: () => ({
    status: 'authenticated',
    data: {
      user: {
        id: 'ada',
        sessionId: 'ada-browser',
        permissions: harness.permissions,
      },
    },
  }),
}))

type Tag = { id: string; name: string }

/** The tags the server holds, and what was asked of it. */
let server: { tags: Tag[]; listFails: boolean; created: string[] }
const reported = vi.fn<(ids: string[]) => void>()
/** The ids the picker last reported as ticked. */
const ticked = () => reported.mock.lastCall?.[0] ?? []

const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

beforeEach(() => {
  harness.permissions = ['tags.manage']
  server = {
    tags: [
      { id: 't1', name: 'blog' },
      { id: 't2', name: 'wip' },
    ],
    listFails: false,
    created: [],
  }
  reported.mockClear()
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
    vi.fn(async (_path: string, init?: RequestInit) => {
      if (init?.method !== 'POST')
        return server.listFails
          ? answer({ error: 'The list is down.' }, 500)
          : answer({ data: server.tags })
      const { name } = JSON.parse(String(init.body)) as { name: string }
      const tag = { id: `new-${name}`, name }
      server.tags = [...server.tags, tag]
      server.created.push(name)
      return answer({ data: tag })
    })
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/**
 * The picker with the ticks held as a chip holds them, and the ticked tags'
 * names read from the list, as a chip reads them.
 */
function Picker() {
  const [value, setValue] = useState<string[]>([])
  const { tags } = useTags()
  return createElement(
    'div',
    null,
    createElement(
      'output',
      { 'data-testid': 'chip' },
      value.map((id) => tags.find((tag) => tag.id === id)?.name ?? '?').join()
    ),
    createElement(
      'output',
      { 'data-testid': 'held' },
      tags.map((tag) => tag.name).join()
    ),
    createElement(TagPicker, {
      value,
      onChange: (ids: string[]) => {
        reported(ids)
        setValue(ids)
      },
    })
  )
}

/** An open popover around `children`, closed as Radix closes it. */
function InPopover({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(true)
  return createElement(
    Popover,
    { open, onOpenChange: setOpen },
    createElement(PopoverTrigger, null, 'Tags'),
    createElement(PopoverContent, null, children)
  )
}

function show(node: ReactNode = createElement(Picker)) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(createElement(QueryClientProvider, { client }, node))
}

const field = () => screen.getByRole<HTMLInputElement>('textbox')
const row = (name: string) => screen.queryByRole('checkbox', { name })
const type = (name: string) =>
  fireEvent.change(field(), { target: { value: name } })
const press = (key: string) => fireEvent.keyDown(field(), { key })

describe('TagPicker', () => {
  it('creates a new name with Enter, ticks it and stays for the next', async () => {
    show()
    await screen.findByRole('checkbox', { name: 'blog' })
    expect(field().getAttribute('aria-label')).toBe('Find or create a tag')

    type('press')
    expect(screen.getByRole('button', { name: 'Create “press”' })).toBeTruthy()
    press('Enter')

    await waitFor(() => expect(ticked()).toEqual(['new-press']))
    expect(server.created).toEqual(['press'])
    await waitFor(() => expect(field().value).toBe(''))
    expect(row('press')?.getAttribute('aria-checked')).toBe('true')
    // The other tags are still there to tick.
    expect(row('blog')).toBeTruthy()
  })

  it('ticks the tag that already has the name, and creates nothing', async () => {
    show()
    await screen.findByRole('checkbox', { name: 'blog' })

    type('  BLOG ')
    expect(screen.queryByRole('button', { name: /^Create/ })).toBeNull()
    press('Enter')

    await waitFor(() => expect(ticked()).toEqual(['t1']))
    expect(server.created).toEqual([])
  })

  it('creates nothing for a role that can’t manage tags', async () => {
    harness.permissions = []
    show()
    await screen.findByRole('checkbox', { name: 'blog' })
    expect(field().getAttribute('aria-label')).toBe('Find a tag')

    type('press')
    expect(screen.queryByRole('button', { name: /^Create/ })).toBeNull()
    expect(screen.getByText('No matching tags.')).toBeTruthy()
    press('Enter')

    // Long enough for a request to have left.
    await new Promise((done) => setTimeout(done, 20))
    expect(server.created).toEqual([])
    expect(ticked()).toEqual([])
  })

  it('holds a tag it created when the list fails to load again', async () => {
    show()
    await screen.findByRole('checkbox', { name: 'blog' })
    server.listFails = true

    type('press')
    press('Enter')

    await waitFor(() => expect(ticked()).toEqual(['new-press']))
    // The list says it failed, and the tag is still known by name.
    expect(
      await screen.findByRole('button', { name: 'Retry loading tags' })
    ).toBeTruthy()
    expect(screen.getByTestId('chip').textContent).toBe('press')
    // In its place by name, as the list has it once it loads.
    expect(screen.getByTestId('held').textContent).toBe('blog,press,wip')

    server.listFails = false
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading tags' }))
    await waitFor(() =>
      expect(row('press')?.getAttribute('aria-checked')).toBe('true')
    )
  })

  it('takes back a typed name on Escape and keeps the popover around it', async () => {
    show(createElement(InPopover, null, createElement(Picker)))
    await screen.findByRole('checkbox', { name: 'blog' })

    type('press')
    press('Escape')
    expect(field().value).toBe('')
    expect(row('blog')).toBeTruthy()

    // With nothing typed, Escape is the popover's again.
    press('Escape')
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull())
  })
})
