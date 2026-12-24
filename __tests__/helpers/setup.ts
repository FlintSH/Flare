import { afterEach, vi } from 'vitest'

let cleanup = () => {}

if (typeof window !== 'undefined') {
  cleanup = (await import('@testing-library/react')).cleanup

  // jsdom lays nothing out and has no media queries.
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  window.matchMedia = (media) => ({
    matches: false,
    media,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  })
  Element.prototype.scrollIntoView = () => {}
}

// Runs after a file's own afterEach. Environment variables stay as they are:
// the database suites set theirs once for all their tests.
afterEach(() => {
  cleanup()
  // Spies before the timers, or a spy on a timer would put a fake one back.
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
