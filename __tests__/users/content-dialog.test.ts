// @vitest-environment jsdom
import { createElement } from 'react'

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { UserContentDialog } from '@/components/dashboard/user-content-dialog'

afterEach(cleanup)

it('asks before it deletes a short link', async () => {
  const pagination = { page: 1, pages: 1, total: 1, limit: 10 }
  const list = { loading: false, failedPage: null, page: 1, pagination }
  const remove = vi.fn()
  render(
    createElement(UserContentDialog, {
      user: { id: 'sam', name: null, email: null },
      files: { ...list, files: [], filters: {} },
      urls: {
        ...list,
        search: '',
        urls: [
          {
            id: 'link-1',
            shortCode: 'docs1',
            targetUrl: 'https://example.com/',
            clicks: 4,
            createdAt: '2026-12-01T00:00:00.000Z',
          },
        ],
        remove,
      },
      can: () => true,
      onClose: () => {},
      onCloseAutoFocus: () => {},
    } as unknown as Parameters<typeof UserContentDialog>[0])
  )
  expect(screen.getByRole('dialog').textContent).toContain(
    "Unnamed account's content"
  )
  fireEvent.mouseDown(screen.getByRole('tab', { name: /Links/ }))
  const choose = (name: string) => {
    fireEvent.keyDown(
      screen.getByRole('button', { name: 'Actions for docs1' }),
      { key: 'Enter' }
    )
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name })
    )
    expect(screen.queryByRole('alertdialog')).toBeNull()
  }
  choose('Cancel')
  expect(remove).not.toHaveBeenCalled()
  choose('Delete link')
  expect(remove).toHaveBeenCalledExactlyOnceWith('link-1')
})
