// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { type LibraryFilters, readLibraryFilters } from '@/lib/library/contract'
import {
  libraryPositionKey,
  readLibraryPosition,
  withLibraryPosition,
} from '@/lib/library/position'

import { useFileLibraryPosition } from '@/hooks/use-file-library-position'

import { hookRenderer } from '../fixtures/hook'

const filters = readLibraryFilters(new URLSearchParams())
const key = libraryPositionKey(filters)
const otherState = { preserved: 'value' }
let onRestore: () => void
/** Moves the address and its history state without telling the hook. */
const go = (path: string, state: unknown = window.history.state) =>
  History.prototype.replaceState.call(window.history, state, '', path)
const dispatch = (type: string) => window.dispatchEvent(new Event(type))
type Props = { selected: LibraryFilters; query: string; scope?: string }
const hook = hookRenderer(({ selected, query, scope }: Props) =>
  useFileLibraryPosition(
    selected,
    '/dashboard',
    query,
    () => onRestore(),
    scope
  )
)
const render = (selected = filters, query = '', scope?: string) =>
  hook.render({ selected, query, scope })

beforeEach(() => {
  go('/dashboard', otherState)
  vi.spyOn(window.history, 'replaceState')
  vi.spyOn(window.history, 'pushState')
  onRestore = vi.fn()
  vi.useFakeTimers()
})
afterEach(() => {
  hook.unmount()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('file library history positions', () => {
  it.each(['bob:first-session', 'alice:replacement-session'])(
    'does not restore another account or browser session position for %s',
    (scope) => {
      const aliceScope = 'alice:first-session'
      const aliceKey = libraryPositionKey(filters, aliceScope)
      go(location.href, withLibraryPosition(otherState, aliceKey, 11999))
      expect(render(filters, '', aliceScope).position.current).toBe(11999)
      expect(render(filters, '', scope).position.current).toBe(0)
      dispatch('popstate')
      expect(render(filters, '', scope).position.current).toBe(0)
      render(filters, '', scope).record(48)
      vi.advanceTimersByTime(500)
      expect(
        readLibraryPosition(
          history.state,
          libraryPositionKey(filters, scope),
          0
        )
      ).toBe(48)
      expect(readLibraryPosition(history.state, aliceKey, 0)).toBe(0)
    }
  )

  it('canonicalizes parsed filters and rejects unrelated or malformed history positions', () => {
    const first = readLibraryFilters(
      new URLSearchParams(
        'types=image/png,image/jpeg&visibility=private,public&page=1&limit=24'
      )
    )
    const equivalent = readLibraryFilters(
      new URLSearchParams(
        'visibility=public,private&types=image/jpeg,image/png'
      )
    )
    expect(libraryPositionKey(first)).toBe(libraryPositionKey(equivalent))
    expect(
      readLibraryPosition(withLibraryPosition(otherState, key, 11999), key, 0)
    ).toBe(11999)
    for (const state of [
      null,
      {},
      withLibraryPosition(otherState, 'different', 99),
      withLibraryPosition(otherState, key, -1),
      withLibraryPosition(otherState, key, 1.5),
    ])
      expect(readLibraryPosition(state, key, 48)).toBe(48)
  })

  it('restores the current entry immediately on mount and preserves legacy page fallback', () => {
    go(location.href, withLibraryPosition(otherState, key, 11999))
    expect(render().position.current).toBe(11999)
    expect(history.replaceState).not.toHaveBeenCalled()
    go('/dashboard?page=3')
    expect(render({ ...filters, page: 3 }, 'page=3').position.current).toBe(48)
  })

  it('bounds scroll writes to twice a second and preserves other history state without changing URL or adding entries', () => {
    const view = render()
    view.record(10)
    vi.advanceTimersByTime(200)
    view.record(20)
    vi.advanceTimersByTime(299)
    expect(history.replaceState).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(history.replaceState).toHaveBeenCalledTimes(1)
    expect(vi.mocked(history.replaceState).mock.calls[0]).toEqual([
      withLibraryPosition(otherState, key, 20),
      '',
    ])
    expect(history.pushState).not.toHaveBeenCalled()
    expect(location.pathname + location.search).toBe('/dashboard')
    view.record(20)
    vi.advanceTimersByTime(500)
    expect(history.replaceState).toHaveBeenCalledTimes(1)
  })

  it('flushes the latest position before a file link navigates and never overwrites its destination entry on cleanup', () => {
    const view = render()
    view.record(11996)
    const link = document.createElement('a')
    link.href = '/alex/holiday.png'
    document.body.append(link)
    link.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    link.remove()
    expect(readLibraryPosition(history.state, key, 0)).toBe(11996)
    go('/alex/holiday.png')
    go(location.href, { ...otherState, sharePage: true })
    view.record(0) // A queued final render during route navigation.
    hook.unmount()
    dispatch('pagehide')
    expect(history.replaceState).toHaveBeenCalledTimes(1)
    expect(history.state).toEqual({ ...otherState, sharePage: true })
  })

  it('does not corrupt an old filter entry while router.push is still committing its URL', () => {
    const selected = { ...filters, search: 'invoice' }
    const view = render(selected) // Local controls changed; URL is still old.
    view.record(48)
    vi.advanceTimersByTime(500)
    expect(history.replaceState).not.toHaveBeenCalled()
    go('/dashboard?search=invoice')
    const committed = render(selected, 'search=invoice')
    committed.record(96)
    vi.advanceTimersByTime(500)
    expect(
      readLibraryPosition(history.state, libraryPositionKey(selected), 0)
    ).toBe(96)
  })

  it('restores same-filter popstate and cancels a pending write from the entry being left', () => {
    const view = render()
    view.record(999)
    go(location.href, withLibraryPosition(otherState, key, 5000))
    dispatch('popstate')
    expect(view.position.current).toBe(5000)
    expect(onRestore).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(500)
    expect(readLibraryPosition(history.state, key, 0)).toBe(5000)
    expect(history.replaceState).not.toHaveBeenCalled()
  })

  it('keeps its place while a sheet opens, steps and closes over it', () => {
    go(location.href, withLibraryPosition(otherState, key, 700))
    let view = render()
    expect(view.position.current).toBe(700)
    view.record(720)
    // The sheet's own entry: no saved place of its own.
    go('/dashboard?file=a')
    go(location.href, null)
    view = render(filters, 'file=a')
    expect(view.position.current).toBe(720)
    go('/dashboard?file=b')
    view = render(filters, 'file=b')
    expect(view.position.current).toBe(720)
    // Back to the library's entry.
    go('/dashboard')
    go(location.href, withLibraryPosition(otherState, key, 700))
    dispatch('popstate')
    view = render()
    expect(view.position.current).toBe(720)
    expect(onRestore).not.toHaveBeenCalled()
  })

  it('keeps its place when React draws a closed sheet before popstate reaches it', () => {
    go(location.href, withLibraryPosition(otherState, key, 700))
    let view = render()
    go('/dashboard?file=a')
    go(location.href, null)
    view = render(filters, 'file=a')
    // Back: the router's listener draws the library's address first.
    go('/dashboard')
    go(location.href, withLibraryPosition(otherState, key, 700))
    view = render()
    dispatch('popstate')
    expect(onRestore).not.toHaveBeenCalled()
    expect(view.position.current).toBe(700)
    // Once that Back is over, a same-address entry still restores.
    vi.advanceTimersByTime(0)
    go(location.href, withLibraryPosition(otherState, key, 1200))
    dispatch('popstate')
    expect(onRestore).toHaveBeenCalledTimes(1)
    expect(view.position.current).toBe(1200)
  })

  it('restores another filter entry after popstate and ignores foreign paths', () => {
    const view = render()
    view.record(48)
    const selected = { ...filters, search: 'invoice' }
    go('/dashboard?search=invoice')
    go(
      location.href,
      withLibraryPosition(otherState, libraryPositionKey(selected), 200)
    )
    dispatch('popstate')
    expect(onRestore).not.toHaveBeenCalled()
    expect(render(selected, 'search=invoice').position.current).toBe(200)
    go('/other')
    dispatch('popstate')
    expect(onRestore).not.toHaveBeenCalled()
    expect(history.replaceState).not.toHaveBeenCalled()
  })

  it('flushes on pagehide and treats restricted history as a recoverable browser limitation', () => {
    const view = render()
    view.record(600)
    dispatch('pagehide')
    expect(readLibraryPosition(history.state, key, 0)).toBe(600)
    vi.mocked(history.replaceState).mockImplementation(() => {
      throw new Error('History quota')
    })
    view.record(900)
    expect(() => vi.advanceTimersByTime(500)).not.toThrow()
    expect(view.position.current).toBe(900)
  })
})
