// @vitest-environment jsdom
import { Suspense, createElement, lazy } from 'react'

import { installChunkRecovery, isChunkLoadError } from '@/client/chunk-recovery'
import {
  DashboardErrorFallback,
  ErrorBoundary,
} from '@/client/pages/error-boundary'
import { preloadRouteChunk } from '@/client/pages/routes'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A tab opened before an upgrade still runs the old build, whose chunk names
// the new build no longer serves: importing one fails the way browsers report
// a 404 for a module script.
const staleChunk = () =>
  new TypeError(
    'Failed to fetch dynamically imported module: http://localhost/assets/dashboard-settings-OLDHASH.js'
  )

let reload: ReturnType<typeof vi.fn>

function stubLocation(path: string) {
  const url = new URL(path, 'http://localhost')
  reload = vi.fn()
  vi.stubGlobal('location', {
    href: url.href,
    origin: url.origin,
    pathname: url.pathname,
    search: url.search,
    hash: url.hash,
    reload,
    assign: vi.fn(),
    replace: vi.fn(),
  })
}

/** The settings page as the old build's tab tries to open it. */
function renderPage(load: () => Promise<{ default: () => unknown }>) {
  const Page = lazy(load as never)
  return render(
    createElement(ErrorBoundary, {
      resetKey: 'user:/dashboard/settings',
      fallback: (retry: () => void) =>
        createElement(DashboardErrorFallback, { onRetry: retry }),
      children: createElement(
        Suspense,
        { fallback: createElement('p', null, 'Loading') },
        createElement(Page)
      ),
    })
  )
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

beforeEach(() => {
  window.sessionStorage.clear()
  stubLocation('/dashboard/settings?section=general')
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('a tab that outlived an upgrade', () => {
  it('loads a page whose chunk is gone from the server instead of showing an error', async () => {
    renderPage(() => Promise.reject(staleChunk()))
    await settle()

    expect(reload).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Couldn’t load this page')).toBeNull()
  })

  it('shows the error when the chunk still fails after that reload, and Try again loads the page again', async () => {
    renderPage(() => Promise.reject(staleChunk()))
    await settle()
    expect(reload).toHaveBeenCalledTimes(1)
    cleanup()

    // The reloaded document starts right after the reload was asked for.
    vi.spyOn(performance, 'timeOrigin', 'get').mockReturnValue(Date.now() + 25)
    renderPage(() => Promise.reject(staleChunk()))
    await settle()

    expect(reload).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Couldn’t load this page')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /try again/i }))
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('shows the error with Try again when the reload doesn’t happen', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    renderPage(() => Promise.reject(staleChunk()))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(reload).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Couldn’t load this page')).toBeNull()

    // For example, someone chose to stay at a "Leave site?" prompt.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000)
    })
    expect(screen.getByText('Couldn’t load this page')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /try again/i }))
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('keeps retrying in place for an error the page itself throws', async () => {
    let fail = true
    function Settings() {
      if (fail) throw new Error('Settings broke')
      return createElement('p', null, 'Settings page')
    }
    renderPage(() => Promise.resolve({ default: Settings }))
    await settle()
    expect(screen.getByText('Couldn’t load this page')).toBeTruthy()

    fail = false
    fireEvent.click(screen.getByRole('button', { name: /try again/i }))
    await settle()
    expect(screen.getByText('Settings page')).toBeTruthy()
    expect(reload).not.toHaveBeenCalled()
  })

  it('does not reload when a chunk fetched ahead of a click fails', async () => {
    const uninstall = installChunkRecovery()
    try {
      await preloadRouteChunk('/dashboard/settings')
      // Worded so that only the listener can mark it as a chunk failure.
      const failure = new Error('network error')
      window.dispatchEvent(
        Object.assign(new Event('vite:preloadError', { cancelable: true }), {
          payload: failure,
        })
      )
      await settle()
      expect(isChunkLoadError(failure)).toBe(true)
      expect(reload).not.toHaveBeenCalled()
    } finally {
      uninstall()
    }
  })
})
