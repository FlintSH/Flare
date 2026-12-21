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

import { RoleMembers } from '@/components/roles/role-members'

const harness = vi.hoisted(() => ({
  toast: vi.fn(),
  refresh: vi.fn(),
  update: vi.fn(async () => null),
}))
vi.mock('@/lib/auth/client', () => ({
  useSession: () => ({
    status: 'authenticated',
    update: harness.update,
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
  useRouter: () => ({ refresh: harness.refresh }),
  useLinkStatus: () => ({ pending: false }),
}))
vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: harness.toast }),
}))

const role = (id: string, name = id) => ({
  id,
  name,
  description: '',
  color: '#64748b',
  position: 5,
  permissions: [] as string[],
  systemKey: null,
})
const EDITORS = { ...role('editors', 'Editors'), memberCount: 2 }
const SUPPORT = role('support', 'Support')

type Account = {
  id: string
  name: string
  email: string
  image: null
  roles: ReturnType<typeof role>[]
}
const account = (id: string, name: string, ...roles: Account['roles']) => ({
  id,
  name,
  email: `${id}@example.test`,
  image: null,
  roles,
})

/** The accounts as the server holds them now. */
let accounts: Account[]
/** What the lists answered when they were first read, which may be older. */
let listed: Account[]
/** Every roles save sent, in order. */
let saves: {
  id: string
  roleIds?: string[]
  addRoleIds?: string[]
  removeRoleIds?: string[]
}[]
/** How the server answers a save, the members list and the lookup by email. */
let answers: {
  save?: () => Response
  members?: () => Response
}

const page = (data: Account[]) =>
  Response.json({
    data,
    pagination: { total: data.length, pageCount: 1, page: 1 },
  })

beforeEach(() => {
  vi.clearAllMocks()
  harness.update.mockImplementation(async () => null)
  accounts = [
    account('alex', 'Alex', EDITORS),
    account('bo', 'Bo', EDITORS),
    account('cy', 'Cy'),
  ]
  listed = structuredClone(accounts)
  saves = []
  answers = {}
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
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://flare.test')
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body))
        saves.push(body)
        if (answers.save) return answers.save()
        const saved = accounts.find((found) => found.id === body.id)
        if (!saved)
          return Response.json({ error: 'User not found' }, { status: 404 })
        if (body.roleIds) {
          saved.roles = body.roleIds.map((id: string) => role(id))
        } else {
          const next = new Set(saved.roles.map((held) => held.id))
          for (const id of body.addRoleIds ?? []) next.add(id)
          for (const id of body.removeRoleIds ?? []) next.delete(id)
          saved.roles = [...next].map((id) => role(id))
        }
        return Response.json({ data: saved })
      }
      if (url.searchParams.get('roleId')) {
        if (answers.members) return answers.members()
        return page(
          (saves.length ? accounts : listed).filter((found) =>
            found.roles.some((held) => held.id === EDITORS.id)
          )
        )
      }
      return page(listed)
    })
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function show() {
  const onChanged = vi.fn()
  render(
    createElement(
      QueryClientProvider,
      {
        client: new QueryClient({
          defaultOptions: { queries: { retry: false } },
        }),
      },
      createElement(RoleMembers, { role: EDITORS, onChanged })
    )
  )
  await screen.findByText('bo@example.test')
  return onChanged
}
const remove = (name: string) =>
  screen.queryByRole('button', { name: `Remove ${name} from Editors` })

async function add(name: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Add people' }))
  const people = await screen.findByRole('listbox', { name: 'People' })
  fireEvent.click(await within(people).findByText(name))
}

describe('role members', () => {
  it('removes only this role so concurrent additions stay intact', async () => {
    const onChanged = await show()
    // Another administrator gave Bo a second role after this list was read.
    accounts[1].roles = [EDITORS, SUPPORT]
    fireEvent.click(remove('Bo')!)
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(saves).toEqual([{ id: 'bo', removeRoleIds: ['editors'] }])
    expect(accounts[1].roles.map((held) => held.id)).toEqual(['support'])
    await waitFor(() => expect(remove('Bo')).toBeNull())
    expect(harness.toast).not.toHaveBeenCalled()
  })

  it('adds only this role so existing memberships stay intact', async () => {
    const onChanged = await show()
    accounts[2].roles = [SUPPORT]
    await add('Cy')
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(saves).toEqual([{ id: 'cy', addRoleIds: ['editors'] }])
    expect(accounts[2].roles.map((held) => held.id)).toEqual([
      'support',
      'editors',
    ])
    const members = screen.getByRole('list', {
      name: 'People with the Editors role',
    })
    expect(await within(members).findByText('Cy')).toBeTruthy()
    // Read to screen readers, since nothing else announces it.
    expect(
      screen.getAllByRole('status').map((node) => node.textContent)
    ).toContain('Cy added to Editors.')
  })

  it('does not offer to remove yourself', async () => {
    await show()
    expect(screen.getByText('alex@example.test')).toBeTruthy()
    expect(remove('Alex')).toBeNull()
    expect(remove('Bo')).not.toBeNull()
  })

  it('says why a save was refused, including when the account is gone', async () => {
    await show()
    answers.save = () =>
      Response.json(
        { error: 'You cannot change this account.' },
        { status: 403 }
      )
    fireEvent.click(remove('Bo')!)
    await waitFor(() =>
      expect(harness.toast).toHaveBeenCalledWith({
        title: 'Couldn’t remove Bo',
        description: 'You cannot change this account.',
        variant: 'destructive',
      })
    )
    expect(remove('Bo')).not.toBeNull()

    harness.toast.mockClear()
    answers.save = undefined
    accounts = accounts.filter((found) => found.id !== 'bo')
    await waitFor(() =>
      expect(remove('Bo')!.hasAttribute('disabled')).toBe(false)
    )
    fireEvent.click(remove('Bo')!)
    await waitFor(() =>
      expect(harness.toast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Couldn’t remove Bo',
          description: 'User not found',
        })
      )
    )
  })

  it('keeps a saved change when only the session could not be read again', async () => {
    accounts[0].roles = []
    listed = structuredClone(accounts)
    harness.update.mockRejectedValue(new Error('offline'))
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const onChanged = await show()
    await add('Alex')
    await waitFor(() => expect(harness.refresh).toHaveBeenCalled())
    expect(saves).toEqual([{ id: 'alex', addRoleIds: ['editors'] }])
    expect(onChanged).toHaveBeenCalled()
    expect(harness.toast).not.toHaveBeenCalled()
    quiet.mockRestore()
  })

  it('says so when the list could not be read again after a change', async () => {
    const onChanged = await show()
    answers.members = () =>
      Response.json({ error: 'Database unavailable' }, { status: 503 })
    fireEvent.click(remove('Bo')!)
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(saves).toEqual([{ id: 'bo', removeRoleIds: ['editors'] }])
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Database unavailable')
    expect(
      within(alert).getByRole('button', { name: 'Try again' })
    ).toBeTruthy()
    // The save itself worked.
    expect(harness.toast).not.toHaveBeenCalled()
  })
})
