// @vitest-environment jsdom
import { createElement, useRef, useState } from 'react'

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FilterPanel } from '@/components/dashboard/file-grid/filter-panel'
import { SearchField } from '@/components/dashboard/file-grid/search-field'

import { type LibraryFilters, readLibraryFilters } from '@/lib/library/contract'
import { type Narrowing, filterTokens } from '@/lib/library/narrowing'

vi.mock('@/components/find/find-host', () => ({
  useFindHost: () => ({ features: {}, manageTags: () => {} }),
}))
// The list of suggestions has its own checks in the browser suite. Here it
// only keeps what the field hands it, so a test can do what a list would.
const list = vi.hoisted(() => ({
  props: undefined as
    | undefined
    | {
        onState: (state: { expanded: boolean }) => void
        leaving: () => void
        close: (restoreFocus?: boolean) => void
      },
}))
vi.mock('@/components/find/library-suggestions', () => ({
  LibrarySuggestions: (props: NonNullable<typeof list.props>) => {
    list.props = props
    return null
  },
}))
vi.mock('@/hooks/use-tags', () => ({
  useTags: () => ({
    tags: [
      { id: 't1', name: 'client', fileCount: 3 },
      { id: 't2', name: 'receipts', fileCount: 1 },
    ],
    loading: false,
    error: null,
    reload: async () => {},
  }),
}))
vi.mock('@/hooks/use-permissions', () => ({
  usePermissions: () => ({ can: () => true, user: null }),
}))

const fileTypes = [
  'image/png',
  'image/jpeg',
  'video/webm',
  'application/pdf',
  'text/plain',
]
const tags = [
  { id: 't1', name: 'client' },
  { id: 't2', name: 'receipts' },
]
const view = (query = '') => readLibraryFilters(new URLSearchParams(query))

/** The library's toolbar over filters held in state, as the grid holds them. */
function Library({
  start = view(),
  onSearch,
  onListed,
  types = fileTypes,
  placeholder,
}: {
  start?: LibraryFilters
  placeholder?: string
  onSearch?: (words: string) => void
  onListed?: (listed: boolean) => void
  types?: string[]
}) {
  const [filters, setFilters] = useState(start)
  const [filtering, setFiltering] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const narrow = (changes: Narrowing) =>
    setFilters((current) => ({ ...current, ...changes }))
  const context = { tags, fileTypes: types }
  const tokens = filterTokens(filters, context, new Date())
  return createElement(
    'div',
    null,
    // eslint-disable-next-line react-hooks/refs -- createElement hands the ref object through as a prop, as JSX would; nothing reads .current here
    createElement(SearchField, {
      boxRef: box,
      filters,
      tokens,
      onSearch: (words: string) => {
        onSearch?.(words)
        narrow({ search: words })
      },
      onNarrow: narrow,
      onListed,
      placeholder,
      // eslint-disable-next-line react-hooks/refs -- createElement hands the ref object through as a prop, as JSX would; nothing reads .current here
      children: createElement(FilterPanel, {
        open: filtering,
        onOpenChange: setFiltering,
        anchor: box,
        filters,
        fileTypes: types,
        tokens,
        onNarrow: narrow,
        onManageTags: () => {},
      }),
    }),
    createElement(
      'output',
      { 'data-testid': 'filters' },
      JSON.stringify(filters)
    )
  )
}

const field = () =>
  screen.getByRole('combobox', {
    name: 'Search your files',
  }) as HTMLInputElement
const filters = (): LibraryFilters =>
  JSON.parse(screen.getByTestId('filters').textContent!)
const tokens = () =>
  screen
    .queryAllByRole('button', { name: /^Remove .* filter$/ })
    .map((token) => token.textContent)
const type = (value: string) => fireEvent.change(field(), { target: { value } })
const rest = () => act(() => vi.advanceTimersByTime(300))
const openPanel = () => {
  fireEvent.click(
    screen.getByRole('button', { name: /^Filter(, \d+ applied)?$/ })
  )
  return within(screen.getByRole('dialog'))
}

beforeEach(() => {
  vi.useFakeTimers()
  // jsdom has no media queries: a wide screen with a mouse.
  window.matchMedia = vi.fn().mockReturnValue({ matches: false })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('the library’s search field', () => {
  it('makes typed words the search once typing rests', () => {
    const onSearch = vi.fn()
    render(createElement(Library, { onSearch }))
    fireEvent.focus(field())
    type('inv')
    type('  invoice ')
    expect(onSearch).not.toHaveBeenCalled()
    rest()
    expect(onSearch.mock.calls).toEqual([['invoice']])
    expect(field().value).toBe('  invoice ')
  })

  it('searches at once on Enter, and keeps the words', () => {
    const onSearch = vi.fn()
    render(createElement(Library, { onSearch }))
    fireEvent.focus(field())
    type('canyon')
    fireEvent.keyDown(field(), { key: 'Enter' })
    expect(onSearch.mock.calls).toEqual([['canyon']])
    rest()
    expect(onSearch).toHaveBeenCalledTimes(1)
    // Kept: Esc has nothing to undo now.
    fireEvent.keyDown(field(), { key: 'Escape' })
    expect(filters().search).toBe('canyon')
  })

  it('goes back to the search it had on Esc', () => {
    render(createElement(Library, { start: view('search=canyon') }))
    expect(field().value).toBe('canyon')
    fireEvent.focus(field())
    type('canyon dunes')
    rest()
    expect(filters().search).toBe('canyon dunes')
    fireEvent.keyDown(field(), { key: 'Escape' })
    expect(field().value).toBe('canyon')
    expect(filters().search).toBe('canyon')
  })

  it('never searches for a secret or a link', () => {
    const onSearch = vi.fn()
    render(createElement(Library, { onSearch }))
    fireEvent.focus(field())
    type('ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8')
    rest()
    type('https://example.com/pricing')
    rest()
    fireEvent.keyDown(field(), { key: 'Enter' })
    fireEvent.blur(field())
    expect(onSearch).not.toHaveBeenCalled()
    expect(filters().search).toBe('')
  })

  it('shows the library’s search again once a link is left behind', () => {
    render(createElement(Library, { start: view('search=canyon') }))
    fireEvent.focus(field())
    type('https://example.com/pricing')
    rest()
    expect(field().value).toBe('https://example.com/pricing')
    fireEvent.blur(field())
    expect(field().value).toBe('canyon')
    expect(filters().search).toBe('canyon')
  })

  it('says while its list is showing, and when it is put away', async () => {
    const onListed = vi.fn()
    render(createElement(Library, { onListed, start: view('folder=f1') }))
    fireEvent.focus(field())
    type('canyon')
    await act(async () => {
      await vi.dynamicImportSettled()
    })
    // Words alone show nothing: the list has to have something to offer.
    expect(onListed.mock.calls.at(-1)).toEqual([false])
    act(() => list.props?.onState({ expanded: true }))
    expect(onListed.mock.calls.at(-1)).toEqual([true])
    act(() => list.props?.onState({ expanded: false }))
    expect(onListed.mock.calls.at(-1)).toEqual([false])
    act(() => list.props?.onState({ expanded: true }))
    // Esc puts the list away and keeps the words.
    fireEvent.keyDown(field(), { key: 'Escape' })
    expect(onListed.mock.calls.at(-1)).toEqual([false])
    expect(field().value).toBe('canyon')
    // New words bring it back; leaving the field puts it away.
    type('canyons')
    act(() => list.props?.onState({ expanded: true }))
    expect(onListed.mock.calls.at(-1)).toEqual([true])
    fireEvent.blur(field())
    expect(onListed.mock.calls.at(-1)).toEqual([false])
  })

  it('keeps the keys when a row that went nowhere puts the list away', async () => {
    render(createElement(Library, { start: view('search=canyon') }))
    act(() => field().focus())
    type('https://example.com/pricing')
    await act(async () => {
      await vi.dynamicImportSettled()
    })
    // What the Shorten row does once the link is made.
    act(() => {
      list.props?.leaving()
      list.props?.close()
    })
    expect(document.activeElement).toBe(field())
    expect(field().value).toBe('canyon')
    // A touch screen's keyboard goes down instead.
    type('https://example.com/pricing')
    window.matchMedia = vi.fn().mockReturnValue({ matches: true })
    act(() => {
      list.props?.leaving()
      list.props?.close()
    })
    expect(document.activeElement).not.toBe(field())
    expect(filters().search).toBe('canyon')
  })

  it('keeps a link out of the search when its row puts the search back and leaves', async () => {
    const onSearch = vi.fn()
    render(createElement(Library, { onSearch, start: view('search=canyon') }))
    act(() => field().focus())
    type('https://example.com/pricing')
    await act(async () => {
      await vi.dynamicImportSettled()
    })
    // What the Shorten row does once the link is made, in one go.
    act(() => {
      list.props?.leaving()
      list.props?.close(false)
    })
    rest()
    expect(onSearch).not.toHaveBeenCalled()
    expect(filters().search).toBe('canyon')
    expect(field().value).toBe('canyon')
    expect(document.activeElement).not.toBe(field())
  })

  it('searches for a filter’s name like any other words', () => {
    const onSearch = vi.fn()
    render(createElement(Library, { onSearch }))
    fireEvent.focus(field())
    type('public')
    rest()
    expect(onSearch.mock.calls).toEqual([['public']])
    expect(tokens()).toEqual([])
  })

  it('shows each filter as a token that comes out on its own', () => {
    render(
      createElement(Library, {
        start: view(
          'types=image/png,image/jpeg,application/pdf&visibility=public&tag=t1'
        ),
      })
    )
    expect(tokens()).toEqual(['Images', 'PDF', 'Public', 'client'])
    fireEvent.click(
      screen.getByRole('button', { name: 'Remove Images filter' })
    )
    expect(tokens()).toEqual(['PDF', 'Public', 'client'])
    expect(filters().types).toEqual(['application/pdf'])
    // The token is gone; the keys go on in the field.
    expect(document.activeElement).toBe(field())
  })

  it('leaves the keyboard down when a token is taken out by touch', () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: true })
    render(createElement(Library, { start: view('visibility=public') }))
    fireEvent.click(
      screen.getByRole('button', { name: 'Remove Public filter' })
    )
    expect(tokens()).toEqual([])
    // Focus goes to the Filter button, which says how many are left.
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Filter' })
    )
  })

  it('keeps the full search name with a compact prompt before and after tokens', () => {
    render(createElement(Library))
    expect(field().placeholder).toBe('Search files')
    cleanup()
    render(createElement(Library, { start: view('visibility=public') }))
    expect(field().placeholder).toBe('Search')
  })

  it('is named for what it searches, with or without tokens', () => {
    render(createElement(Library, { placeholder: 'Search in Wallpapers' }))
    const scoped = () =>
      screen.getByRole('combobox', {
        name: 'Search in Wallpapers',
      }) as HTMLInputElement
    expect(scoped().placeholder).toBe('Search in Wallpapers')
    cleanup()
    render(
      createElement(Library, {
        placeholder: 'Search in Wallpapers',
        start: view('visibility=public'),
      })
    )
    expect(scoped().placeholder).toBe('Search')
  })

  it('takes the last token out with Backspace in an empty field', () => {
    render(createElement(Library, { start: view('visibility=public&tag=t1') }))
    fireEvent.focus(field())
    fireEvent.keyDown(field(), { key: 'Backspace' })
    expect(tokens()).toEqual(['Public'])
    // Not while the field has words, wherever the caret is.
    type('ab')
    field().setSelectionRange(0, 0)
    fireEvent.keyDown(field(), { key: 'Backspace' })
    expect(tokens()).toEqual(['Public'])
  })

  it('leaves tokens a phone keeps behind the count to the panel', () => {
    window.matchMedia = vi.fn((query: string) => ({
      matches: query === '(max-width: 639px)',
    })) as unknown as typeof window.matchMedia
    render(createElement(Library, { start: view('visibility=public&tag=t1') }))
    fireEvent.focus(field())
    fireEvent.keyDown(field(), { key: 'Backspace' })
    expect(tokens()).toEqual(['Public', 'client'])
    // One token shows on a phone, so Backspace can take it.
    cleanup()
    render(createElement(Library, { start: view('visibility=public') }))
    fireEvent.focus(field())
    fireEvent.keyDown(field(), { key: 'Backspace' })
    expect(tokens()).toEqual([])
  })

  it('tells a phone to count the filters when the field has no room for their tokens', () => {
    const crowded = () => field().closest('[data-crowded]') !== null
    render(createElement(Library, { start: view('visibility=public') }))
    // One token fits a phone's field, until there are words beside it.
    expect(crowded()).toBe(false)
    fireEvent.focus(field())
    type('can')
    expect(crowded()).toBe(true)
    cleanup()
    render(createElement(Library, { start: view('visibility=public&tag=t1') }))
    expect(crowded()).toBe(true)
    // The tokens hide and the Filter button's count shows, on phones only.
    const [token] = screen.getAllByRole('button', {
      name: /^Remove .* filter$/,
    })
    expect(token.className).toContain(
      'group-data-[crowded]/field:max-sm:hidden'
    )
    const count = within(
      screen.getByRole('button', { name: 'Filter, 2 applied' })
    ).getByText('2')
    expect(count.className).toContain(
      'group-data-[crowded]/field:max-sm:inline'
    )
    expect(count.className).toContain('hidden')
    cleanup()
    // Words alone crowd nothing.
    render(createElement(Library, { start: view('search=canyon') }))
    expect(crowded()).toBe(false)
  })

  it('names its list only while there is one', () => {
    render(createElement(Library))
    fireEvent.focus(field())
    type('canyon')
    // The list is mocked away here: none to point at.
    expect(field().getAttribute('aria-controls')).toBeNull()
    expect(field().getAttribute('aria-expanded')).toBe('false')
  })

  it('clears the words, and leaves the filters and the folder', () => {
    render(
      createElement(Library, {
        start: view('folder=f1&search=canyon&visibility=public'),
      })
    )
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(field().value).toBe('')
    expect(tokens()).toEqual(['Public'])
    expect(filters()).toMatchObject({
      search: '',
      folder: 'f1',
      visibility: ['public'],
    })
    expect(document.activeElement).toBe(field())
    // No words, nothing to clear: filters come out by their tokens.
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull()
  })

  it('clears words it never searched for without searching for them', () => {
    const onSearch = vi.fn()
    render(createElement(Library, { onSearch }))
    fireEvent.focus(field())
    type('can')
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))
    rest()
    expect(onSearch).not.toHaveBeenCalled()
    expect(field().value).toBe('')
  })

  it('follows a search that changed somewhere else', () => {
    const { rerender } = render(
      createElement(Library, { key: 'a', start: view('search=one') })
    )
    expect(field().value).toBe('one')
    rerender(createElement(Library, { key: 'b', start: view() }))
    expect(field().value).toBe('')
  })
})

describe('the Filter panel', () => {
  it('has a name', () => {
    render(createElement(Library))
    openPanel()
    expect(screen.getByRole('dialog', { name: 'Filters' })).toBeTruthy()
  })

  it('chooses kinds of file, each a whole group of types', () => {
    render(createElement(Library))
    const panel = openPanel()
    const type = within(panel.getByRole('region', { name: 'Type' }))
    expect(
      type.getAllByRole('button').map((choice) => choice.textContent)
    ).toEqual(['Images', 'Videos', 'Documents'])
    fireEvent.click(type.getByRole('button', { name: 'Images' }))
    expect(filters().types).toEqual(['image/jpeg', 'image/png'])
    expect(tokens()).toEqual(['Images'])
    expect(
      type.getByRole('button', { name: 'Images' }).getAttribute('aria-pressed')
    ).toBe('true')
    fireEvent.click(type.getByRole('button', { name: 'Images' }))
    expect(filters().types).toEqual([])
  })

  it('lists a chosen kind’s types under it', () => {
    render(createElement(Library))
    const type = within(openPanel().getByRole('region', { name: 'Type' }))
    expect(type.queryByRole('group')).toBeNull()
    // A kind with one type has nothing more to list.
    fireEvent.click(type.getByRole('button', { name: 'Videos' }))
    expect(type.queryByRole('group')).toBeNull()
    fireEvent.click(type.getByRole('button', { name: 'Documents' }))
    const documents = within(
      type.getByRole('group', { name: 'Document types' })
    )
    const marked = () =>
      documents
        .getAllByRole('button')
        .map((choice) => [
          choice.textContent,
          choice.getAttribute('aria-pressed'),
        ])
    // The tint a chosen choice has: what's in the results.
    const tinted = () =>
      documents
        .getAllByRole('button')
        .filter((choice) => choice.className.includes('bg-primary/10'))
        .map((choice) => choice.textContent)
    // None marked: the kind is all of them, and they all show as in.
    expect(marked()).toEqual([
      ['PDF', 'false'],
      ['Plain text', 'false'],
    ])
    expect(tinted()).toEqual(['PDF', 'Plain text'])
    expect(tokens()).toEqual(['Videos', 'Documents'])
    // From the whole kind, choosing a type is that type alone.
    fireEvent.click(documents.getByRole('button', { name: 'Plain text' }))
    expect(marked()).toEqual([
      ['PDF', 'false'],
      ['Plain text', 'true'],
    ])
    expect(tinted()).toEqual(['Plain text'])
    expect(tokens()).toEqual(['Videos', 'Plain text'])
    expect(
      type
        .getByRole('button', { name: 'Documents' })
        .getAttribute('aria-pressed')
    ).toBe('mixed')
    // Every type chosen is the whole kind again.
    fireEvent.click(documents.getByRole('button', { name: 'PDF' }))
    expect(marked()).toEqual([
      ['PDF', 'false'],
      ['Plain text', 'false'],
    ])
    expect(tinted()).toEqual(['PDF', 'Plain text'])
    expect(tokens()).toEqual(['Videos', 'Documents'])
  })

  it('lists a kind’s types without saying the kind again', () => {
    render(createElement(Library, { start: view('types=image/png') }))
    const type = within(openPanel().getByRole('region', { name: 'Type' }))
    fireEvent.click(type.getByRole('button', { name: 'Documents' }))
    expect(type.getByRole('group', { name: 'Image types' }).textContent).toBe(
      'JPEGPNG'
    )
    expect(
      type.getByRole('group', { name: 'Document types' }).textContent
    ).toBe('PDFPlain text')
  })

  it('has no Type section before the account has files', () => {
    render(createElement(Library, { types: [] }))
    const panel = openPanel()
    expect(panel.queryByRole('region', { name: 'Type' })).toBeNull()
    expect(panel.getByRole('region', { name: 'Access' })).toBeTruthy()
  })

  it('shows each type when part of a group is chosen', () => {
    render(createElement(Library, { start: view('types=image/png') }))
    const type = within(openPanel().getByRole('region', { name: 'Type' }))
    expect(
      type.getByRole('button', { name: 'Images' }).getAttribute('aria-pressed')
    ).toBe('mixed')
    const images = within(type.getByRole('group', { name: 'Image types' }))
    expect(
      images.getByRole('button', { name: 'PNG' }).getAttribute('aria-pressed')
    ).toBe('true')
    fireEvent.click(images.getByRole('button', { name: 'JPEG' }))
    expect(tokens()).toEqual(['Images'])
  })

  it('hands the keys to the kind when its last type goes, and its line with it', () => {
    render(createElement(Library, { start: view('types=image/png') }))
    const type = within(openPanel().getByRole('region', { name: 'Type' }))
    const png = within(
      type.getByRole('group', { name: 'Image types' })
    ).getByRole('button', { name: 'PNG' })
    png.focus()
    fireEvent.click(png)
    expect(filters().types).toEqual([])
    expect(type.queryByRole('group')).toBeNull()
    expect(document.activeElement).toBe(
      type.getByRole('button', { name: 'Images' })
    )
  })

  it('names the dates picked on the calendar on its button', () => {
    render(
      createElement(Library, {
        start: view(
          'dateFrom=2026-11-03T00:00:00.000Z&dateTo=2026-11-20T23:59:59.999Z'
        ),
      })
    )
    const [range] = tokens()
    const panel = openPanel()
    const dates = panel.getByRole('button', { name: `Choose dates, ${range}` })
    expect(dates.textContent).toBe(range)
    expect(panel.queryByRole('button', { name: 'Choose dates' })).toBeNull()
  })

  it('says how many filters are applied on its button', () => {
    render(createElement(Library, { start: view('visibility=public&tag=t1') }))
    expect(
      screen.getByRole('button', { name: 'Filter, 2 applied' })
    ).toBeTruthy()
  })

  it('adds visibility, a tag and a date, and stays open', () => {
    render(createElement(Library))
    const panel = openPanel()
    // The calendar's button says whether it's open, and nothing else.
    const dates = panel.getByRole('button', { name: 'Choose dates' })
    expect(dates.getAttribute('aria-expanded')).toBe('false')
    expect(dates.hasAttribute('aria-pressed')).toBe(false)
    fireEvent.click(panel.getByRole('button', { name: 'Private' }))
    fireEvent.click(panel.getByRole('button', { name: 'Password protected' }))
    fireEvent.click(panel.getByRole('button', { name: 'client' }))
    fireEvent.click(panel.getByRole('button', { name: 'receipts' }))
    fireEvent.click(panel.getByRole('button', { name: 'Past 30 days' }))
    expect(tokens()).toEqual([
      'Private',
      'Password protected',
      'receipts',
      'Past 30 days',
    ])
    expect(filters().tag).toBe('t2')
    expect(filters().dateTo).toBeNull()
    // Choosing it again takes it out.
    fireEvent.click(panel.getByRole('button', { name: 'Past 30 days' }))
    expect(filters().dateFrom).toBeNull()
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('clears the filters and leaves the words', () => {
    render(
      createElement(Library, {
        start: view('search=canyon&visibility=public&tag=t1'),
      })
    )
    const panel = openPanel()
    fireEvent.click(panel.getByRole('button', { name: 'Clear filters' }))
    expect(tokens()).toEqual([])
    expect(filters().search).toBe('canyon')
    expect(panel.queryByRole('button', { name: 'Clear filters' })).toBeNull()
    // The button went with the filters; the keys stay in the panel.
    expect(document.activeElement).toBe(screen.getByRole('dialog'))
  })
})
