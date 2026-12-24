// @vitest-environment jsdom
import { createElement } from 'react'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useUserManagement } from '@/hooks/use-user-management'

const harness = vi.hoisted(() => ({
  fetch: vi.fn(),
  toast: vi.fn(),
  refresh: vi.fn(),
}))
vi.mock('@/lib/auth/client', () => ({
  useSession: () => ({
    status: 'authenticated',
    data: { user: { id: 'admin', sessionId: 'browser' } },
  }),
}))
vi.mock('@/lib/router/navigation', () => ({
  useRouter: () => ({ refresh: harness.refresh }),
}))
vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: harness.toast }),
}))

/** What the server lists, by search; writes answer with `written`. */
let written: () => Response | Promise<Response>
const listed: string[] = []

function show(search = '') {
  const client = new QueryClient()
  return renderHook(({ search }) => useUserManagement({ search, roleId: '' }), {
    initialProps: { search },
    wrapper: ({ children }) =>
      createElement(QueryClientProvider, { client }, children),
  })
}

const form = { name: 'New user', email: 'new@example.test', roleIds: [] }

beforeEach(() => {
  vi.clearAllMocks()
  listed.length = 0
  written = () => Response.json({ data: { id: 'someone' } })
  vi.stubGlobal('fetch', harness.fetch)
  harness.fetch.mockImplementation((path: string, init?: RequestInit) => {
    if (init?.method && init.method !== 'GET') return Promise.resolve(written())
    listed.push(path)
    const query = new URLSearchParams(path.split('?')[1])
    // Five pages; one past the end comes back as the last.
    const page = Math.min(Number(query.get('page')), 5)
    return Promise.resolve(
      Response.json({
        data: [{ id: 'u', name: `${query.get('search')}${page}` }],
        pagination: { page, pageCount: 5, total: 101, limit: 25 },
      })
    )
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('optional user fields', () => {
  it.each(['', '   '])(
    'submits a blank vanity URL as null when saving an administrator edit (%j)',
    async (vanityId) => {
      const { result } = show()
      await act(() =>
        result.current.updateUser('existing', {
          name: 'Edited user',
          password: '',
          vanityId,
        })
      )
      const [, init] = harness.fetch.mock.calls.find(
        ([, init]) => init?.method === 'PUT'
      )!
      expect(JSON.parse(init.body)).toEqual({
        id: 'existing',
        name: 'Edited user',
        vanityId: null,
      })
    }
  )
})

describe('the user list', () => {
  it('starts other filters on page 1', async () => {
    const { result, rerender } = show()
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    act(() => result.current.showPage(3))
    await waitFor(() => expect(result.current.users[0].name).toBe('3'))
    rerender({ search: 'Matching' })
    await waitFor(() => expect(result.current.users[0].name).toBe('Matching1'))
    expect(result.current.pagination?.page).toBe(1)
    rerender({ search: '' })
    await waitFor(() => expect(result.current.users[0].name).toBe('1'))
  })

  it('says when it can’t load, and tries the same page again', async () => {
    const { result } = show()
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    harness.fetch.mockRejectedValueOnce(new TypeError('offline'))
    act(() => result.current.showPage(2))
    await waitFor(() => expect(result.current.loadError).toBe(true))
    act(() => result.current.retry())
    await waitFor(() => expect(result.current.users[0]?.name).toBe('2'))
    expect(result.current.loadError).toBe(false)
  })

  it.each(['create', 'update', 'delete', 'avatar'] as const)(
    'reads the filters chosen while a slow %s ran again after it',
    async (operation) => {
      const { result, rerender } = show()
      await waitFor(() => expect(result.current.isLoading).toBe(false))
      let finish!: (response: Response) => void
      written = () => new Promise<Response>((resolve) => (finish = resolve))
      let change!: Promise<void>
      act(() => {
        change =
          operation === 'create'
            ? result.current.createUser(form)
            : operation === 'update'
              ? result.current.updateUser('u', form)
              : operation === 'delete'
                ? result.current.deleteUser('u')
                : result.current.removeUserAvatar('u')
      })
      await waitFor(() => expect(result.current.isLoading).toBe(true))
      rerender({ search: 'Matching' })
      await waitFor(() =>
        expect(result.current.users[0].name).toBe('Matching1')
      )
      // The rows are here; the change isn't.
      expect(result.current.isLoading).toBe(true)
      listed.length = 0
      await act(async () => {
        finish(Response.json({ data: { id: 'u' } }))
        await change
      })
      expect(listed).toEqual([expect.stringContaining('search=Matching')])
      await waitFor(() => expect(result.current.isLoading).toBe(false))
    }
  )

  it('keeps overlapping changes loading until both finish', async () => {
    const { result } = show()
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    const finish: ((response: Response) => void)[] = []
    written = () => new Promise<Response>((resolve) => finish.push(resolve))
    let first!: Promise<void>
    let second!: Promise<void>
    act(() => {
      first = result.current.removeUserAvatar('first')
      second = result.current.removeUserAvatar('second')
    })
    await waitFor(() => expect(finish).toHaveLength(2))
    await act(async () => {
      finish[0](new Response(null, { status: 204 }))
      await first
    })
    expect(result.current.isLoading).toBe(true)
    await act(async () => {
      finish[1](new Response(null, { status: 204 }))
      await second
    })
    await waitFor(() => expect(result.current.isLoading).toBe(false))
  })

  it('preserves the server explanation and rejects a blocked account deletion', async () => {
    const message = 'Keep at least one accessible administrator.'
    written = () => Response.json({ error: message }, { status: 409 })
    const { result } = show()
    await act(() =>
      expect(result.current.deleteUser('last-administrator')).rejects.toThrow(
        message
      )
    )
    expect(harness.toast).toHaveBeenCalledWith(
      expect.objectContaining({ description: message, variant: 'destructive' })
    )
    expect(harness.refresh).not.toHaveBeenCalled()
  })
})
