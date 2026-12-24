// @vitest-environment jsdom
import {
  isChunkLoadError,
  reloadAfterChunkError,
  reloadPage,
} from '@/client/chunk-recovery'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let reload: ReturnType<typeof vi.fn>

function stubLocation(path: string) {
  const url = new URL(path, 'http://localhost')
  reload = vi.fn()
  vi.stubGlobal('location', {
    href: url.href,
    pathname: url.pathname,
    search: url.search,
    hash: url.hash,
    reload,
  })
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  window.sessionStorage.clear()
  stubLocation('/dashboard/profile?section=uploads')
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('chunk load errors', () => {
  it('recognizes how Chromium, Firefox, Safari and Vite word a missing chunk', () => {
    for (const message of [
      'Failed to fetch dynamically imported module: http://localhost/assets/a-1.js',
      'error loading dynamically imported module: http://localhost/assets/a-1.js',
      'Importing a module script failed.',
      'Unable to preload CSS for /assets/a-1.css',
    ]) {
      expect(isChunkLoadError(new TypeError(message)), message).toBe(true)
    }
    expect(isChunkLoadError(new Error('Cannot read properties of null'))).toBe(
      false
    )
    expect(isChunkLoadError(null)).toBe(false)
  })
})

describe('reloading after a chunk error', () => {
  it('reloads an address once, and again after a minute or for another one', () => {
    reloadAfterChunkError()
    expect(reload).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(59_000)
    reloadAfterChunkError()
    expect(reload).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(1_000)
    reloadAfterChunkError()
    expect(reload).toHaveBeenCalledTimes(2)

    stubLocation('/dashboard/users')
    reloadAfterChunkError()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('does not reload by itself when session storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })
    reloadAfterChunkError()
    expect(reload).not.toHaveBeenCalled()

    reloadPage()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('records a reload someone asked for, so a failure after it shows the error', () => {
    reloadPage()
    expect(reload).toHaveBeenCalledTimes(1)
    reloadAfterChunkError()
    expect(reload).toHaveBeenCalledTimes(1)
  })
})
