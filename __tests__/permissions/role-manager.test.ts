// @vitest-environment jsdom
import { createElement } from 'react'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { RoleManager } from '@/components/roles/role-manager'

const harness = vi.hoisted(() => ({ toast: vi.fn() }))
vi.mock('@/lib/auth/client', () => ({
  useSession: () => ({
    status: 'authenticated',
    update: async () => null,
    data: {
      user: {
        id: 'alex',
        name: 'Alex',
        sessionId: 'alex-browser',
        permissions: ['administrator'],
        roles: [{ position: 100 }],
      },
    },
  }),
}))
vi.mock('@/lib/router/navigation', () => ({
  useRouter: () => ({ refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(),
  useLinkStatus: () => ({ pending: false }),
}))
vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: harness.toast }),
}))

const role = (id: string, name: string, memberCount: number) => ({
  id,
  name,
  description: '',
  color: '#64748b',
  position: 5,
  permissions: [] as string[],
  systemKey: null,
  memberCount,
})
const ROLES = [
  role('editors', 'Editors', 2),
  role('solo', 'Solo', 1),
  role('empty', 'Empty', 0),
]

/** Every request that changed something, as "METHOD path". */
let writes: string[]

beforeEach(() => {
  vi.clearAllMocks()
  writes = []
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
    () => ({ matches: false }) as unknown as MediaQueryList
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (init?.method && init.method !== 'GET') {
        writes.push(`${init.method} ${path}`)
        return Response.json({ id: 'new-role' })
      }
      if (path.startsWith('/api/roles')) return Response.json({ roles: ROLES })
      return Response.json({
        data: [],
        pagination: { total: 0, pageCount: 1, page: 1 },
      })
    })
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function show() {
  render(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(RoleManager)
    )
  )
  await screen.findByRole('button', { name: /^Editors/ })
}
const button = (name: string | RegExp) => screen.getByRole('button', { name })

/** What the delete confirmation says about the role picked in the list. */
async function deleteLine(name: string) {
  fireEvent.click(button(new RegExp(`^${name}`)))
  fireEvent.click(button('Delete'))
  const dialog = await screen.findByRole('alertdialog')
  const line = dialog.querySelector('p')?.textContent
  fireEvent.click(button('Cancel'))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  return line
}

describe('roles page', () => {
  it('opens with "New role", submits a new one with "Create role" and a saved one with "Save role"', async () => {
    await show()
    expect(screen.queryByRole('button', { name: 'Create role' })).toBeNull()
    expect(button('Save role')).toBeTruthy()

    fireEvent.click(button('New role'))
    const name = screen.getByLabelText('Role name')
    await waitFor(() => expect(document.activeElement).toBe(name))
    expect(screen.queryByRole('button', { name: 'Save role' })).toBeNull()
    fireEvent.change(name, { target: { value: 'Reviewers' } })
    fireEvent.click(button('Create role'))
    await waitFor(() => expect(writes).toEqual(['POST /api/roles']))
  })

  it.each([
    ['edits the role as it is now', true],
    ['shows only why the roles could not be read', false],
  ])('with a list kept from another page, %s', async (_outcome, answers) => {
    if (!answers)
      vi.mocked(fetch).mockResolvedValue(
        Response.json({ error: 'Roles are away.' }, { status: 500 })
      )
    const client = new QueryClient()
    client.setQueryData(
      ['roles', 'alex', 'alex-browser', '/api/roles'],
      { roles: [role('editors', 'Old name', 2)] },
      { updatedAt: Date.now() - 1000 }
    )
    render(
      createElement(QueryClientProvider, { client }, createElement(RoleManager))
    )
    if (answers) expect(await screen.findByDisplayValue('Editors')).toBeTruthy()
    else expect(await screen.findByText('Roles are away.')).toBeTruthy()
    expect(screen.queryByText('Old name')).toBeNull()
  })

  it('does not save the role when Enter is pressed in the permission search', async () => {
    await show()
    fireEvent.click(button('New role'))
    fireEvent.change(screen.getByLabelText('Role name'), {
      target: { value: 'Reviewers' },
    })
    const search = screen.getByRole('textbox', { name: 'Search permissions' })
    fireEvent.change(search, { target: { value: 'invite' } })
    // False: the key's default, submitting the form, was prevented.
    expect(fireEvent.keyDown(search, { key: 'Enter' })).toBe(false)
    expect(writes).toEqual([])
  })

  it('names the members a deleted role is taken from, and says nothing of them when it has none', async () => {
    await show()
    expect(await deleteLine('Editors')).toBe(
      'This removes the role from 2 members. They keep permissions from Everyone and their other roles. This cannot be undone.'
    )
    expect(await deleteLine('Solo')).toBe(
      'This removes the role from 1 member. They keep permissions from Everyone and their other roles. This cannot be undone.'
    )
    expect(await deleteLine('Empty')).toBe('This cannot be undone.')
  })

  it('says a role without members was deleted, and nothing more', async () => {
    await show()
    fireEvent.click(button(/^Empty/))
    fireEvent.click(button('Delete'))
    await screen.findByRole('alertdialog')
    fireEvent.click(button('Delete role'))
    await waitFor(() =>
      expect(harness.toast).toHaveBeenCalledWith({
        title: 'Role deleted',
        description: undefined,
      })
    )
    expect(writes).toEqual(['DELETE /api/roles/empty'])
  })
})
