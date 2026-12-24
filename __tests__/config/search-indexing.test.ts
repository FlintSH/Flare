// @vitest-environment jsdom
import { createElement } from 'react'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SearchIndexing } from '@/components/settings/search-indexing'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('existing files in Search settings', () => {
  const saved = { visualSearch: false, ocr: true }
  const showIndex = (queued = 48, failed = 0, cachedQueue = queued) => {
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity } },
    })
    client.setQueryData(['settings', 'search-index', false, true], {
      queued,
      failed,
      accounts: [],
      accountCount: 0,
      failures: [],
      ocr: {
        enabled: true,
        model: { status: 'ready' },
        files: 55,
        read: 7,
        older: 0,
      },
      visualSearch: { enabled: false },
    })
    client.setQueryData(
      ['settings', 'search-index', 'live'],
      {
        queued: cachedQueue,
        now: [],
        recent: [],
        throughput: [0],
        perMinute: 0,
      },
      { updatedAt: Date.now() - 1000 }
    )
    render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(SearchIndexing, { canManage: true, saved })
      )
    )
    return screen.getByRole('button', { name: /existing files/i })
  }

  beforeEach(() => {
    localStorage.clear()
    // Hold requests open so we can inspect controls before the reply.
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => {}))
    )
  })

  it.each([
    [48, 0, 'Pause'],
    [0, 48, 'Index existing files'],
  ] as const)(
    'uses the newer count of %i while refreshing a cached count of %i',
    (queued, cached, action) => {
      const toggle = showIndex(queued, 0, cached)
      expect(fetch).not.toHaveBeenCalled()
      fireEvent.click(toggle)
      expect(screen.getByRole('button', { name: action })).toBeTruthy()
      expect(fetch).toHaveBeenCalledWith(
        '/api/settings/search-index/live',
        expect.objectContaining({ method: 'GET' })
      )
    }
  )

  it('remembers both choices and never opens itself when work starts', () => {
    const toggle = showIndex(0)
    expect(toggle.textContent).toContain('Ready to index')
    expect(screen.queryByText('Index existing files')).toBeNull()
    fireEvent.click(toggle)
    expect(screen.getByText('Index existing files')).toBeTruthy()
    cleanup()
    const active = showIndex()
    expect(active.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('Pause')).toBeTruthy()
    fireEvent.click(active)
    cleanup()
    const closed = showIndex(44, 2)
    expect(closed.getAttribute('aria-expanded')).toBe('false')
    expect(closed.textContent).toContain('44 left · 2 failed')
    expect(screen.queryByText('Pause')).toBeNull()
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(fetch).toHaveBeenCalledWith(
      '/api/settings/search-index',
      expect.objectContaining({ method: 'GET' })
    )
  })

  it('still opens and closes when browser storage is blocked', () => {
    const denied = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('blocked')
      })
    try {
      const toggle = showIndex()
      fireEvent.click(toggle)
      expect(toggle.getAttribute('aria-expanded')).toBe('true')
      fireEvent.click(toggle)
      expect(toggle.getAttribute('aria-expanded')).toBe('false')
    } finally {
      denied.mockRestore()
    }
  })
})
