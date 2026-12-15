// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import {
  useUserFiles,
  useUserUrls,
} from '@/components/dashboard/use-user-content'

import type { User } from '@/hooks/use-user-management'

const { request, toast } = vi.hoisted(() => ({
  request: vi.fn(),
  toast: vi.fn(),
}))
vi.mock('@/lib/client/request', () => ({ apiRequest: request }))
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.useRealTimers()
})

const user = { id: 'alice' } as User

it.each(['files', 'urls'] as const)(
  'discards stale %s on failure and retries the same filtered page',
  async (kind) => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const response = {
      [kind]: [{ id: 'first' }],
      pagination: { page: 1, total: 11, pages: 2, limit: 10 },
    }
    request
      .mockResolvedValueOnce(response)
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValueOnce({
        [kind]: [{ id: 'last' }],
        pagination: { ...response.pagination, page: 2 },
      })
    const hook = kind === 'files' ? useUserFiles : useUserUrls
    const { result } = renderHook(() => hook(user))
    act(() => {
      const list = result.current
      if ('filter' in list) list.filter({ search: 'lake' })
      else list.setSearch('lake')
    })
    await act(() => vi.advanceTimersByTimeAsync(300).then(() => {}))
    expect(result.current.pagination?.total).toBe(11)
    await act(async () => result.current.showPage(2))
    const failed = result.current
    expect(failed.failedPage).toBe(2)
    expect(failed.pagination).toBeNull()
    expect('files' in failed ? failed.files : failed.urls).toEqual([])
    expect(toast).not.toHaveBeenCalled()
    await act(async () => failed.showPage(failed.failedPage!))
    expect(request.mock.calls[2]).toEqual(request.mock.calls[1])
    expect(request.mock.calls[2][0]).toContain('search=lake')
    expect(result.current.failedPage).toBeNull()
    expect(result.current.pagination?.page).toBe(2)
  }
)

it.each(['file delete', 'file update', 'link delete'] as const)(
  'a delayed %s cannot reload the previous account or search',
  async (operation) => {
    vi.useFakeTimers()
    const hook = operation === 'link delete' ? useUserUrls : useUserFiles
    const { result, rerender } = renderHook((account: User) => hook(account), {
      initialProps: user,
    })
    let finish!: () => void
    request.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve
      })
    )
    const list = result.current
    const write =
      operation === 'file update' && 'update' in list
        ? list.update('old', { visibility: 'PRIVATE' }, 'Updated')
        : list.remove('old')
    if (operation === 'file update' && 'filter' in list) {
      act(() => list.filter({ search: 'new' }))
    } else {
      act(() => {
        list.cancel()
        list.reset()
      })
      rerender({ ...user, id: 'bob' })
    }
    const rows = [{ id: 'current' }]
    request.mockResolvedValueOnce({
      files: rows,
      urls: rows,
      pagination: { page: 1, pages: 1, total: 1, limit: 10 },
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(request.mock.calls[1][0]).toContain(
      operation === 'file update' ? 'search=new' : '/users/bob/'
    )
    await act(async () => {
      finish()
      await write
    })
    expect(request).toHaveBeenCalledTimes(2)
    const active = result.current
    expect('files' in active ? active.files : active.urls).toEqual(rows)
    expect(active.loading).toBe(false)
  }
)
