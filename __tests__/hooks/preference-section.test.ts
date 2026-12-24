// @vitest-environment jsdom
import { act } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  PROFILE_ANCHOR_ALIASES,
  PROFILE_SECTIONS,
  PROFILE_SECTION_ALIASES,
  SETTINGS_SECTIONS,
  SETTINGS_SECTION_ALIASES,
} from '@/lib/preferences/navigation'

import { usePreferenceSection } from '@/hooks/use-preference-section'

import { hookRenderer } from '../fixtures/hook'

const settings = hookRenderer(() =>
  usePreferenceSection(
    SETTINGS_SECTIONS,
    'appearance',
    SETTINGS_SECTION_ALIASES
  )
)
const profile = hookRenderer(() =>
  usePreferenceSection(
    PROFILE_SECTIONS,
    'account',
    PROFILE_SECTION_ALIASES,
    PROFILE_ANCHOR_ALIASES
  )
)
const render = () => settings.render()
const renderProfile = () => profile.render()

/** Moves the address without telling the hook. */
const go = (path: string) =>
  History.prototype.replaceState.call(window.history, null, '', path)
const address = () => location.pathname + location.search + location.hash
const dispatch = (type: string) =>
  act(() => void window.dispatchEvent(new Event(type)))
const nextFrame = () => act(() => void vi.advanceTimersByTime(16))

const scrollIntoView = vi.fn()
/** Puts a page on screen with an open-on-demand section around the target. */
function page(id: string) {
  document.body.innerHTML = `<details id="other"></details><details id="around"><div id="${id}"></div></details>`
  document.getElementById(id)!.scrollIntoView = scrollIntoView
}
const open = (id: string) =>
  (document.getElementById(id) as HTMLDetailsElement).open

const observers: { resized: () => void; observed: unknown; done: boolean }[] =
  []

beforeEach(() => {
  vi.useFakeTimers()
  observers.length = 0
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observer
      constructor(resized: () => void) {
        this.observer = { resized, observed: null as unknown, done: false }
        observers.push(this.observer)
      }
      observe(target: unknown) {
        this.observer.observed = target
      }
      disconnect() {
        this.observer.done = true
      }
    }
  )
  go('/dashboard/settings?section=advanced&recovery=1')
  page('advanced-styles')
  vi.spyOn(window.history, 'replaceState')
  vi.spyOn(window.history, 'pushState')
})

afterEach(() => {
  settings.unmount()
  profile.unmount()
  scrollIntoView.mockReset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('preference browser navigation', () => {
  it('replaces a legacy entry and reveals only its target disclosure after rendering', () => {
    expect(render()[0]).toBe('appearance')
    expect(address()).toBe(
      '/dashboard/settings?section=appearance&recovery=1#advanced-styles'
    )
    expect(history.pushState).not.toHaveBeenCalled()
    expect(scrollIntoView).not.toHaveBeenCalled()
    nextFrame()
    expect(open('around')).toBe(true)
    expect(open('other')).toBe(false)
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start' })
  })

  it('clears stale card anchors when selecting a section', () => {
    const [, select] = render()
    act(() => select('storage'))
    expect(render()[0]).toBe('storage')
    expect(history.pushState).toHaveBeenCalledWith(
      null,
      '',
      '/dashboard/settings?section=storage&recovery=1'
    )
    nextFrame()
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('restores aliased sections and default sections with back and forward', () => {
    render()
    go('/dashboard/settings?section=about')
    dispatch('popstate')
    expect(render()[0]).toBe('general')
    expect(address()).toContain('?section=general#instance-information')
    go('/dashboard/settings')
    dispatch('popstate')
    expect(render()[0]).toBe('general')
    go('/dashboard/settings?section=email')
    dispatch('popstate')
    expect(render()[0]).toBe('email')
  })

  it('updates the visible section while letting a link manage history', () => {
    const [, select] = render()
    const before = address()
    act(() => select('storage', { updateHistory: false }))
    expect(render()[0]).toBe('storage')
    expect(address()).toBe(before)
    expect(history.pushState).not.toHaveBeenCalled()
  })

  it('opens a canonical fragment target when a native link changes the hash', () => {
    go('/dashboard/settings?section=appearance&recovery=1')
    render()
    nextFrame()
    expect(scrollIntoView).not.toHaveBeenCalled()
    go('/dashboard/settings?section=appearance&recovery=1#advanced-styles')
    dispatch('hashchange')
    expect(history.replaceState).toHaveBeenCalledWith(
      null,
      '',
      '/dashboard/settings?section=appearance&recovery=1#advanced-styles'
    )
    nextFrame()
    expect(open('around')).toBe(true)
    expect(scrollIntoView).toHaveBeenCalledOnce()
  })

  it('does not scroll hidden targets or throw on malformed fragments', () => {
    render()
    document.body.hidden = true
    nextFrame()
    document.body.hidden = false
    expect(scrollIntoView).not.toHaveBeenCalled()
    go('/dashboard/settings?section=appearance#%E0%A4%A')
    expect(() => dispatch('hashchange')).not.toThrow()
    nextFrame()
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('follows a card that moved to another section, and reveals it there', () => {
    page('password')
    go('/dashboard/profile?section=account#password')
    expect(renderProfile()[0]).toBe('security')
    expect(address()).toBe('/dashboard/profile?section=security#password')
    expect(history.pushState).not.toHaveBeenCalled()
    nextFrame()
    expect(scrollIntoView).toHaveBeenCalledOnce()

    // Back to an entry that still has the old address.
    go('/dashboard/profile?section=appearance')
    dispatch('popstate')
    expect(renderProfile()[0]).toBe('account')
    expect(address()).toBe('/dashboard/profile?section=account')
  })

  it('puts a revealed card back while the page loads, until the reader moves it', () => {
    page('login-history')
    go('/dashboard/profile?section=account#login-history')
    renderProfile()
    const settling = observers.at(-1)!
    expect(settling.observed).toBe(document.body)
    nextFrame()
    expect(scrollIntoView).toHaveBeenCalledOnce()

    // The cards above finish loading and push the target down.
    settling.resized()
    expect(scrollIntoView).toHaveBeenCalledTimes(2)

    expect(settling.done).toBe(false)
    dispatch('wheel')
    expect(settling.done).toBe(true)
  })

  it('stops following a revealed card once the page has had time to load', () => {
    render()
    const settling = observers.at(-1)!
    vi.advanceTimersByTime(2999)
    expect(settling.done).toBe(false)
    vi.advanceTimersByTime(1)
    expect(settling.done).toBe(true)
  })
})
