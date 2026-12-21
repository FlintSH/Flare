// @vitest-environment jsdom
import {
  cameFromChunkReload,
  installChunkRecovery,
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

/** Pretend this document's navigation began `ms` after now. */
function documentStartsIn(ms: number) {
  vi.spyOn(performance, 'timeOrigin', 'get').mockReturnValue(Date.now() + ms)
}

beforeEach(() => {
  window.sessionStorage.clear()
  stubLocation('/dashboard/profile?section=uploads')
})

afterEach(() => {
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

  it('counts any import Vite reports through vite:preloadError', () => {
    const uninstall = installChunkRecovery()
    const error = new SyntaxError('Unexpected token')
    window.dispatchEvent(
      Object.assign(new Event('vite:preloadError', { cancelable: true }), {
        payload: error,
      })
    )
    uninstall()
    expect(isChunkLoadError(error)).toBe(true)
    expect(isChunkLoadError(new SyntaxError('Unexpected token'))).toBe(false)
  })
})

describe('reloading after a chunk error', () => {
  it('reloads once per address, then leaves the next document to show the error', () => {
    expect(reloadAfterChunkError()).toBe(true)
    expect(reload).toHaveBeenCalledTimes(1)

    documentStartsIn(40)
    expect(cameFromChunkReload()).toBe(true)
    expect(reloadAfterChunkError()).toBe(false)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('counts time spent at a "Leave site?" prompt as part of the reload', () => {
    reloadAfterChunkError()
    documentStartsIn(45_000)
    expect(cameFromChunkReload()).toBe(true)
  })

  it('reloads again for another address, an old record, or a refused reload', () => {
    reloadAfterChunkError()
    documentStartsIn(40)
    stubLocation('/dashboard/users')
    expect(reloadAfterChunkError()).toBe(true)

    window.sessionStorage.clear()
    stubLocation('/dashboard/users')
    reloadAfterChunkError()
    documentStartsIn(5 * 60_000)
    expect(cameFromChunkReload()).toBe(false)

    // The reload was asked for in this same document and didn't happen.
    window.sessionStorage.clear()
    vi.spyOn(performance, 'timeOrigin', 'get').mockReturnValue(
      Date.now() - 10_000
    )
    reloadAfterChunkError()
    expect(cameFromChunkReload()).toBe(false)
  })

  it('does not reload by itself when session storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })
    expect(reloadAfterChunkError()).toBe(false)
    expect(reload).not.toHaveBeenCalled()

    reloadPage()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('records a reload someone asked for, so a failure after it shows the error', () => {
    reloadPage()
    expect(reload).toHaveBeenCalledTimes(1)
    documentStartsIn(30)
    expect(reloadAfterChunkError()).toBe(false)
  })
})
