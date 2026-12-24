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
import { afterEach, expect, it, vi } from 'vitest'

import { UserContentDialog } from '@/components/dashboard/user-content-dialog'

const request = vi.hoisted(() => vi.fn())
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

afterEach(cleanup)

it('asks before it deletes a short link', async () => {
  request.mockImplementation(async () => ({
    files: [],
    urls: [
      {
        id: 'link-1',
        shortCode: 'docs1',
        targetUrl: 'https://example.com/',
        clicks: 4,
        createdAt: '2026-12-01T00:00:00.000Z',
      },
    ],
    pagination: { page: 1, pages: 1, total: 1, limit: 10 },
  }))
  const deletions = () =>
    request.mock.calls.filter(([, init]) => init?.method === 'DELETE')
  render(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(UserContentDialog, {
        user: { id: 'sam', name: null, email: null },
        open: true,
        can: () => true,
        onClose: () => {},
        onCloseAutoFocus: () => {},
      } as unknown as Parameters<typeof UserContentDialog>[0])
    )
  )
  expect(screen.getByRole('dialog').textContent).toContain(
    "Unnamed account's content"
  )
  fireEvent.mouseDown(screen.getByRole('tab', { name: /Links/ }))
  const choose = async (name: string) => {
    fireEvent.keyDown(
      await screen.findByRole('button', { name: 'Actions for docs1' }),
      { key: 'Enter' }
    )
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name })
    )
    expect(screen.queryByRole('alertdialog')).toBeNull()
  }
  await choose('Cancel')
  expect(deletions()).toEqual([])
  await choose('Delete link')
  await waitFor(() =>
    expect(deletions()).toEqual([
      ['/api/users/sam/urls/link-1', expect.anything()],
    ])
  )
})
