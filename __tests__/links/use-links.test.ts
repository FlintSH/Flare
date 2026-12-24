// @vitest-environment jsdom
import { type ReactNode, createElement } from 'react'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { useLinks } from '@/components/links/use-links'

vi.mock('@/lib/auth/client', () => ({
  useSession: () => ({
    status: 'authenticated',
    data: { user: { id: 'owner', sessionId: 'browser' } },
  }),
}))

afterEach(() => vi.unstubAllGlobals())

it('forgets one link once nothing shows it, so a deleted one is not shown again', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ urls: [{ id: 'demo' }] }))
  const client = new QueryClient()
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children)
  const sheet = renderHook(() => useLinks('demo'), { wrapper })
  await waitFor(() => expect(sheet.result.current.links).toHaveLength(1))

  sheet.unmount()

  await waitFor(() => expect(client.getQueryCache().getAll()).toEqual([]))
})
