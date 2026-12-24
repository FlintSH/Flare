// @vitest-environment jsdom
import { createElement } from 'react'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { LinksManager } from '@/components/links/links-manager'

const { copyText, toast } = vi.hoisted(() => ({
  copyText: vi.fn(),
  toast: vi.fn(),
}))
vi.mock('@/lib/client/clipboard', () => ({ copyText }))
vi.mock('@/hooks/use-toast', () => ({ toast }))
vi.mock('@/hooks/use-permissions', () => ({
  usePermissions: () => ({ can: () => true }),
}))
vi.mock('@/lib/auth/client', () => ({
  useSession: () => ({
    status: 'authenticated',
    data: { user: { id: 'owner', sessionId: 'browser' } },
  }),
}))

const link = {
  id: 'demo',
  userId: 'owner',
  targetUrl: 'https://example.com/launch',
  shortCode: 'launch',
  createdAt: '2026-01-01T00:00:00Z',
  clicks: 4,
}
const url = window.location.origin + '/u/launch'
const rowCopy = () => screen.getByRole('button', { name: 'Copy ' + url })

beforeEach(async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('fetch', async () => Response.json({ urls: [link] }))
  copyText.mockResolvedValue(true)
  render(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(LinksManager)
    )
  )
  await waitFor(rowCopy)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('short link copy feedback', () => {
  it('confirms a row copy inline and announces it without an extra notification', async () => {
    fireEvent.click(rowCopy())
    await screen.findByText('Copied')
    expect(copyText).toHaveBeenCalledWith(url)
    expect(screen.getByRole('status').textContent).toBe('Copied ' + url)
    expect(toast).not.toHaveBeenCalled()
  })

  it('keeps Copied for two seconds after the last of two copies', async () => {
    vi.useFakeTimers()
    const copyRow = () => act(async () => fireEvent.click(rowCopy()))
    const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms))
    try {
      await copyRow()
      wait(1500)
      await copyRow()
      wait(1500)
      expect(screen.queryByText('Copied')).not.toBeNull()
      wait(500)
      expect(screen.queryByText('Copied')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('confirms a composer copy even when the matching row is filtered out', async () => {
    fireEvent.change(screen.getByLabelText('Search links'), {
      target: { value: 'absent' },
    })
    fireEvent.change(screen.getByLabelText('Link to shorten'), {
      target: { value: link.targetUrl },
    })
    fireEvent.click(screen.getByRole('button', { name: /Copy existing link/ }))
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({ title: 'Link copied' })
    )
    expect(copyText).toHaveBeenCalledWith(url)
  })

  it('keeps recovery instructions when clipboard access fails', async () => {
    copyText.mockResolvedValueOnce(false)
    fireEvent.click(rowCopy())
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({
          variant: 'destructive',
          description: expect.stringContaining('right-click'),
        })
      )
    )
    expect(screen.queryByText('Copied')).toBeNull()
  })
})
