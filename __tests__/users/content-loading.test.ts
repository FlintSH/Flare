// @vitest-environment jsdom
import { createElement } from 'react'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import {
  useUserFiles,
  useUserUrls,
} from '@/components/dashboard/use-user-content'

const { request, toast } = vi.hoisted(() => ({
  request: vi.fn(),
  toast: vi.fn(),
}))
vi.mock('@/lib/auth/client', () => ({
  useSession: () => ({
    status: 'authenticated',
    data: { user: { id: 'admin', sessionId: 'browser' } },
  }),
}))
vi.mock('@/lib/client/request', async (original) => ({
  ...(await original<typeof import('@/lib/client/request')>()),
  apiRequest: request,
}))
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }))

/** How many rows match, two pages of them. */
let total: number
/** The answers to writes. */
let write: () => Promise<unknown>

beforeEach(() => {
  total = 11
  write = async () => ({ visibility: 'PRIVATE', hasPassword: false })
  request.mockImplementation(async (path: string, init?: RequestInit) => {
    if (init?.method) return write()
    const query = new URLSearchParams(path.split('?')[1])
    const pages = Math.ceil(total / 10)
    const page = Math.min(Number(query.get('page')), pages)
    const rows = [
      { id: `${path.split('/')[3]} ${query.get('search')} ${page}` },
    ]
    return {
      files: rows,
      urls: rows,
      pagination: { page, pages, total, limit: 10 },
    }
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

/** The two lists behind the same names. */
function show(kind: 'files' | 'urls', userId = 'alice') {
  const client = new QueryClient()
  const { result } = renderHook(
    () => {
      const files = useUserFiles(userId)
      const urls = useUserUrls(userId)
      return kind === 'files'
        ? {
            ...files,
            rows: files.page?.files,
            search: (search: string) => files.filter({ search }),
          }
        : { ...urls, rows: urls.page?.urls, search: urls.setSearch }
    },
    {
      wrapper: ({ children }) =>
        createElement(QueryClientProvider, { client }, children),
    }
  )
  return result
}
const row = (result: ReturnType<typeof show>) => result.current.rows?.[0]?.id
const reads = (kind: string) =>
  request.mock.calls.filter(
    ([path, init]) => !init?.method && path.includes(`/${kind}?`)
  )

it.each(['files', 'urls'] as const)(
  'discards stale %s on failure and retries the same filtered page',
  async (kind) => {
    const result = show(kind)
    await waitFor(() => expect(result.current.loading).toBe(false))
    act(() => result.current.search('lake'))
    // Until typing rests and the answer is in, the rows are the old search's.
    expect(result.current.loading).toBe(true)
    await waitFor(() => expect(row(result)).toBe('alice lake 1'))
    request.mockRejectedValueOnce(new Error('unavailable'))
    act(() => result.current.showPage(2))
    await waitFor(() => expect(result.current.failed).toBe(true))
    expect(result.current.page).toBeUndefined()
    expect(toast).not.toHaveBeenCalled()
    act(() => result.current.retry())
    await waitFor(() => expect(row(result)).toBe('alice lake 2'))
    expect(result.current.failed).toBe(false)
    const [failed, retried] = reads(kind).slice(-2)
    expect(retried[0]).toBe(failed[0])
  }
)

it.each(['files', 'urls'] as const)(
  'shows the last page once the only row of a later page of %s is deleted',
  async (kind) => {
    const result = show(kind)
    await waitFor(() => expect(result.current.loading).toBe(false))
    act(() => result.current.showPage(2))
    await waitFor(() => expect(row(result)).toBe('alice  2'))
    total = 10
    await act(async () => void (await result.current.remove('last')))
    await waitFor(() => expect(row(result)).toBe('alice  1'))
    expect(result.current.page?.pagination.page).toBe(1)
  }
)

it.each(['files', 'urls'] as const)(
  'a delayed delete never brings back the search it was made in (%s)',
  async (kind) => {
    const result = show(kind)
    await waitFor(() => expect(result.current.loading).toBe(false))
    let finish!: () => void
    write = () => new Promise<void>((resolve) => (finish = resolve))
    const removal = result.current.remove('old')
    act(() => result.current.search('new'))
    await waitFor(() => expect(row(result)).toBe('alice new 1'))
    const before = reads(kind).length
    await act(async () => {
      finish()
      await removal
    })
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(row(result)).toBe('alice new 1')
    for (const [path] of reads(kind).slice(before))
      expect(path).toContain('search=new')
  }
)

it('answers a saved change with the access as stored, and a refused one with nothing', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { result } = renderHook(() => useUserFiles('alice'), {
    wrapper: ({ children }) =>
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        children
      ),
  })
  await act(async () => {
    expect(
      await result.current.update('a', { visibility: 'PRIVATE' }, 'Now private')
    ).toEqual({ visibility: 'PRIVATE', hasPassword: false })
  })
  expect(toast).toHaveBeenLastCalledWith({ title: 'Now private' })
  write = async () => {
    throw new Error('unavailable')
  }
  await act(async () => {
    expect(
      await result.current.update('a', { visibility: 'PUBLIC' }, 'Now public')
    ).toBeUndefined()
  })
  expect(toast).toHaveBeenLastCalledWith({
    title: 'Couldn’t update the file',
    description: 'Try again.',
    variant: 'destructive',
  })
})
