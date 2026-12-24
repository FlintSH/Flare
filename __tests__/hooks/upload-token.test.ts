// @vitest-environment jsdom
import { type ReactNode, createElement } from 'react'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { useUploadToken } from '@/hooks/use-upload-token'

import { hookRenderer } from '../fixtures/hook'

const toast = vi.hoisted(() => vi.fn())
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }))
const session = {
  status: 'authenticated',
  data: { user: { id: 'ada', sessionId: 'browser' } },
}
vi.mock('@/lib/auth/client', () => ({ useSession: () => session }))

const fetchMock = vi.fn<typeof fetch>()
const client = new QueryClient()
const { render, unmount } = hookRenderer(
  () => useUploadToken(),
  ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children)
)

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  unmount()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it.each([
  [
    Response.json({ error: 'Too many requests' }, { status: 429 }),
    'Too many requests',
  ],
  [new Response('Bad gateway', { status: 502 }), 'Try again.'],
])(
  'keeps the token and says why when it can’t be replaced',
  async (refusal, reason) => {
    fetchMock.mockResolvedValueOnce(Response.json({ uploadToken: 'first' }))
    render()
    await vi.waitFor(() => expect(render().uploadToken).toBe('first'))
    fetchMock.mockResolvedValueOnce(refusal)
    await act(() => render().handleRefreshToken())
    expect(toast).toHaveBeenLastCalledWith({
      title: 'Couldn’t replace upload token',
      description: reason,
      variant: 'destructive',
    })
    expect(render()).toMatchObject({
      uploadToken: 'first',
      isLoadingToken: false,
    })
  }
)
