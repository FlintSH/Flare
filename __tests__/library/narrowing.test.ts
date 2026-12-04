import { describe, expect, it } from 'vitest'

import {
  type LibraryFilters,
  UNFILED,
  UNTAGGED,
  readLibraryFilters,
} from '@/lib/library/contract'
import {
  DATE_PRESETS,
  NOTHING_NARROWED,
  NO_FILTERS,
  activePreset,
  dateRangeLabel,
  filterTokens,
  isNarrowed,
  knownFileTypes,
  nothingMatches,
  presetRange,
  searchPrompt,
  suggestFilters,
  typeGroups,
  withType,
} from '@/lib/library/narrowing'

const view = (changes: Partial<LibraryFilters> = {}): LibraryFilters => ({
  ...readLibraryFilters(new URLSearchParams()),
  ...changes,
})

const context = {
  tags: [
    { id: 't1', name: 'client' },
    { id: 't2', name: 'receipts' },
    { id: 't3', name: 'Café menus' },
  ],
  fileTypes: [
    'image/png',
    'image/jpeg',
    'video/webm',
    'application/pdf',
    'text/plain',
  ],
}
// Friday 4 December 2026, mid-afternoon, in the reader's time zone.
const now = new Date(2026, 11, 4, 15, 30)
const labels = (filters: LibraryFilters) =>
  filterTokens(filters, context, now).map((token) => token.label)
const suggested = (text: string, filters = view()) =>
  suggestFilters(text, filters, context, now).map(
    (suggestion) => suggestion.label
  )

describe('type groups', () => {
  it('lists the account’s types under the library’s headings, in its order', () => {
    expect(typeGroups(context.fileTypes)).toEqual([
      { group: 'Images', types: ['image/jpeg', 'image/png'] },
      { group: 'Videos', types: ['video/webm'] },
      { group: 'Documents', types: ['application/pdf', 'text/plain'] },
    ])
  })

  it('counts a repeated type once', () => {
    expect(typeGroups(['image/png', 'image/png'])).toEqual([
      { group: 'Images', types: ['image/png'] },
    ])
  })
})

describe('filter tokens', () => {
  it('has none for the whole library', () => {
    expect(labels(view())).toEqual([])
    expect(labels(view({ search: 'invoice', folder: 'f1' }))).toEqual([])
  })

  it('names a whole group once, and a part of one by its types', () => {
    expect(labels(view({ types: ['image/png', 'image/jpeg'] }))).toEqual([
      'Images',
    ])
    expect(labels(view({ types: ['image/png'] }))).toEqual(['PNG'])
    // The only type of its group goes by the group's name.
    expect(labels(view({ types: ['video/webm'] }))).toEqual(['Videos'])
  })

  it('takes out only its own filter', () => {
    const filters = view({
      types: ['image/png', 'image/jpeg', 'application/pdf'],
      visibility: ['public', 'hasPassword'],
      tag: 't1',
    })
    const tokens = filterTokens(filters, context, now)
    expect(tokens.map((token) => token.label)).toEqual([
      'Images',
      'PDF',
      'Public',
      'Password protected',
      'client',
    ])
    expect(tokens[0].without).toEqual({ types: ['application/pdf'] })
    expect(tokens[1].without).toEqual({ types: ['image/png', 'image/jpeg'] })
    expect(tokens[2].without).toEqual({ visibility: ['hasPassword'] })
    expect(tokens[4].without).toEqual({ tag: null })
  })

  it('keeps a type from an old address whose files are gone', () => {
    expect(labels(view({ types: ['audio/mpeg'] }))).toHaveLength(1)
  })

  it('names tags, the untagged filter and a tag it can’t name yet', () => {
    expect(labels(view({ tag: UNTAGGED }))).toEqual(['Untagged'])
    expect(labels(view({ tag: 'gone' }))).toEqual(['Selected tag'])
    // While the tags are on their way it isn't called gone.
    expect(
      filterTokens(
        view({ tag: 't1' }),
        { ...context, tags: [], tagsLoading: true },
        now
      ).map((token) => token.label)
    ).toEqual(['Tag'])
  })

  it('names dates by their preset, or by the days chosen', () => {
    const week = DATE_PRESETS.find((preset) => preset.id === 'week')!
    expect(labels(view({ ...presetRange(week, now) }))).toEqual(['Past 7 days'])
    const from = new Date(2026, 9, 1).toISOString()
    const to = new Date(2026, 9, 31, 23, 59, 59).toISOString()
    expect(labels(view({ dateFrom: from }))).toEqual(['Since Oct 1'])
    expect(labels(view({ dateTo: to }))).toEqual(['Until Oct 31'])
    expect(labels(view({ dateFrom: from, dateTo: to }))).toEqual(['Oct 1 – 31'])
    expect(
      filterTokens(view({ dateFrom: from }), context, now)[0].without
    ).toEqual({ dateFrom: null, dateTo: null })
  })

  it('says a month once, this year not at all, and another year in full', () => {
    const range = (from: Date, to: Date) => dateRangeLabel(from, to, now)
    const late = (year: number, month: number, date: number) =>
      new Date(year, month, date, 23, 59, 59)
    expect(range(new Date(2026, 10, 3), late(2026, 10, 20))).toBe('Nov 3 – 20')
    expect(range(new Date(2026, 10, 3), late(2026, 11, 2))).toBe(
      'Nov 3 – Dec 2'
    )
    // One day is that day.
    expect(range(new Date(2026, 10, 3), late(2026, 10, 3))).toBe('Nov 3')
    expect(range(new Date(2025, 10, 3), late(2025, 10, 20))).toBe(
      'Nov 3 – 20, 2025'
    )
    expect(range(new Date(2025, 10, 3), late(2025, 11, 2))).toBe(
      'Nov 3 – Dec 2, 2025'
    )
    // Across a new year, both ends say theirs.
    expect(range(new Date(2025, 11, 30), late(2026, 0, 2))).toBe(
      'Dec 30, 2025 – Jan 2, 2026'
    )
    expect(dateRangeLabel(new Date(2025, 10, 3), null, now)).toBe(
      'Since Nov 3, 2025'
    )
    expect(dateRangeLabel(null, late(2025, 10, 3), now)).toBe(
      'Until Nov 3, 2025'
    )
  })

  it('doesn’t name a date before the reader’s time zone is known', () => {
    const from = new Date(2026, 9, 1).toISOString()
    expect(filterTokens(view({ dateFrom: from }), context, null)[0].label).toBe(
      'Upload date'
    )
  })
})

describe('date presets', () => {
  it('start at the reader’s midnight and have no end', () => {
    const starts = Object.fromEntries(
      DATE_PRESETS.map((preset) => [preset.id, preset.from(now)])
    )
    expect(starts.today).toEqual(new Date(2026, 11, 4))
    expect(starts.week).toEqual(new Date(2026, 10, 28))
    expect(starts.month).toEqual(new Date(2026, 10, 5))
    expect(starts.year).toEqual(new Date(2026, 0, 1))
    expect(presetRange(DATE_PRESETS[0], now)).toEqual({
      dateFrom: new Date(2026, 11, 4).toISOString(),
      dateTo: null,
    })
  })

  it('are recognized later the same day, and not the day after', () => {
    const today = view(presetRange(DATE_PRESETS[0], now))
    expect(activePreset(today, new Date(2026, 11, 4, 23, 59))?.id).toBe('today')
    expect(activePreset(today, new Date(2026, 11, 5, 0, 1))).toBeUndefined()
    expect(
      activePreset({ ...today, dateTo: now.toISOString() }, now)
    ).toBeUndefined()
  })
})

describe('filters that typed words could mean', () => {
  it('needs two letters', () => {
    expect(suggested('p')).toEqual([])
    expect(suggested('  ')).toEqual([])
  })

  it('matches a type by its name or MIME ending, and a group by its words', () => {
    expect(suggested('png')).toEqual(['PNG'])
    expect(suggested('PDF')).toEqual(['PDF'])
    expect(suggested('images')).toEqual(['Images'])
    expect(suggested('photos')).toEqual(['Images'])
    expect(suggested('docs')).toEqual(['Documents'])
  })

  it('offers a group that holds one type by the group’s name', () => {
    expect(suggested('videos')).toEqual(['Videos'])
    expect(suggested('clips')).toEqual(['Videos'])
    expect(suggested('webm')).toEqual(['Videos'])
    expect(suggestFilters('webm', view(), context, now)[0].apply).toEqual({
      types: ['video/webm'],
    })
  })

  it('says when the words are a filter’s whole name', () => {
    const exact = (text: string) =>
      suggestFilters(text, view(), context, now)[0].exact
    for (const name of [
      'today',
      'Public',
      'png',
      'images',
      'webm',
      'client',
      'café  menus',
      'untagged',
      'past 7 days',
    ])
      expect(exact(name), name).toBe(true)
    // The start of a name, or another word for the filter, is still a
    // search first.
    for (const word of ['tod', 'pub', 'photos', 'week', 'locked', 'no tag'])
      expect(exact(word), word).toBe(false)
  })

  it('matches visibility, tags and dates', () => {
    expect(suggested('pub')).toEqual(['Public'])
    expect(suggested('locked')).toEqual(['Password protected'])
    expect(suggested('rec')).toEqual(['receipts'])
    expect(suggested('cafe')).toEqual(['Café menus'])
    expect(suggested('menus')).toEqual(['Café menus'])
    expect(suggested('untagged')).toEqual(['Untagged'])
    expect(suggested('today')).toEqual(['Today'])
    expect(suggested('last week')).toEqual(['Past 7 days'])
  })

  it('reads the whole text: a filter word inside a search is part of it', () => {
    expect(suggested('png invoice')).toEqual([])
    expect(suggested('my public notes')).toEqual([])
  })

  it('puts what was typed in full before what it only begins', () => {
    const tags = [
      { id: 'a', name: 'publications' },
      { id: 'b', name: 'public' },
    ]
    expect(
      suggestFilters('public', view(), { ...context, tags }, now).map(
        (suggestion) => `${suggestion.kind}:${suggestion.label}`
      )
    ).toEqual(['visibility:Public', 'tag:public', 'tag:publications'])
  })

  it('leaves out filters already in effect, and adds to the rest', () => {
    expect(suggested('png', view({ types: ['image/png'] }))).toEqual([])
    expect(suggested('pub', view({ visibility: ['public'] }))).toEqual([])
    expect(suggested('client', view({ tag: 't1' }))).toEqual([])
    const [jpeg] = suggestFilters(
      'jpeg',
      view({ types: ['image/png'] }),
      context,
      now
    )
    expect(jpeg.apply).toEqual({ types: ['image/png', 'image/jpeg'] })
    const [priv] = suggestFilters(
      'private',
      view({ visibility: ['public'] }),
      context,
      now
    )
    expect(priv.apply).toEqual({ visibility: ['public', 'private'] })
  })

  it('narrows a whole kind to the type the words name, as the panel does', () => {
    const images = ['image/png', 'image/jpeg']
    const [png] = suggestFilters(
      'png',
      view({ types: [...images, 'application/pdf'] }),
      context,
      now
    )
    expect(png.label).toBe('PNG')
    expect(png.apply).toEqual({ types: ['application/pdf', 'image/png'] })
    // The one chosen out of its kind is in effect; the other adds to it.
    expect(suggested('png', view({ types: ['image/png'] }))).toEqual([])
    expect(withType(['image/png'], 'image/jpeg', images)).toEqual(images)
    expect(withType(images, 'image/jpeg', images)).toEqual(['image/jpeg'])
  })

  it('answers to the extension people write, where the name does not say it', () => {
    expect(suggested('jpg')).toEqual(['JPEG'])
    expect(suggested('txt')).toEqual(['Plain text'])
    // Under its filter already, there is nothing to offer.
    expect(suggested('jpg', view({ types: ['image/jpeg'] }))).toEqual([])
  })

  it('offers no more than its limit', () => {
    const tags = Array.from({ length: 9 }, (_, index) => ({
      id: `p${index}`,
      name: `project ${index}`,
    }))
    expect(
      suggestFilters('project', view(), { ...context, tags }, now)
    ).toHaveLength(4)
  })

  it('offers Untagged only to an account with tags', () => {
    expect(
      suggestFilters('untagged', view(), { ...context, tags: [] }, now)
    ).toEqual([])
  })
})

describe('whether the library is narrowed', () => {
  it('counts words and filters, not the folder or the order', () => {
    expect(isNarrowed(view())).toBe(false)
    expect(
      isNarrowed(view({ folder: 'f1', sortBy: 'oldest', groupBy: 'month' }))
    ).toBe(false)
    expect(isNarrowed(view({ search: 'a' }))).toBe(true)
    expect(isNarrowed(view({ visibility: ['private'] }))).toBe(true)
    expect(isNarrowed(view({ dateTo: now.toISOString() }))).toBe(true)
  })

  it('is undone by NOTHING_NARROWED', () => {
    const narrowed = view({
      search: 'a',
      tag: 't1',
      types: ['image/png'],
      visibility: ['public'],
      dateFrom: now.toISOString(),
      dateTo: now.toISOString(),
      folder: 'f1',
    })
    const cleared = { ...narrowed, ...NOTHING_NARROWED }
    expect(isNarrowed(cleared)).toBe(false)
    expect(cleared.folder).toBe('f1')
  })
})

describe('what an empty result says', () => {
  it('takes the filters out before the words', () => {
    const both = nothingMatches(
      view({ search: 'canyon', visibility: ['public'], tag: 't1' }),
      2
    )
    expect(both.title).toBe('No files match “canyon” with these filters')
    expect(both.action).toBe('Clear filters')
    expect(both.changes).toEqual(NO_FILTERS)
    expect(both.changes).not.toHaveProperty('search')
    expect(
      nothingMatches(view({ search: 'canyon', tag: 't1' }), 1)
    ).toMatchObject({
      title: 'No files match “canyon” with this filter',
      action: 'Clear filter',
    })
  })

  it('widens a folder’s search to every file', () => {
    expect(
      nothingMatches(view({ search: 'canyon', folder: 'f1' }), 0)
    ).toMatchObject({
      title: 'Nothing in this folder matches “canyon”',
      action: 'Search all files',
      changes: { folder: null },
    })
    expect(
      nothingMatches(view({ search: 'canyon', folder: UNFILED }), 0).title
    ).toBe('No unfiled files match “canyon”')
  })

  it('offers to clear words that match nothing anywhere', () => {
    expect(nothingMatches(view({ search: ' canyon ' }), 0)).toMatchObject({
      title: 'No files match “canyon”',
      action: 'Clear search',
      changes: { search: '' },
    })
    const long = nothingMatches(view({ search: 'a'.repeat(60) }), 0).title
    expect(long).toBe(`No files match “${'a'.repeat(40)}…”`)
  })

  it('offers the filter that words finding nothing name in full', () => {
    const [today] = suggestFilters('today', view(), context, now, 1)
    expect(today.exact).toBe(true)
    const alone = nothingMatches(view({ search: 'today' }), 0, today)
    expect(alone.title).toBe('No files match “today”')
    expect(alone.action).toBe('Filter by Today')
    // The words become the filter: they stop being a search.
    expect(alone.changes).toEqual({ ...today.apply, search: '' })
    // Before any other way out: with filters, or in a folder.
    expect(
      nothingMatches(view({ search: 'today', tag: 't1' }), 1, today)
    ).toMatchObject({
      title: 'No files match “today” with this filter',
      action: 'Filter by Today',
    })
    expect(
      nothingMatches(view({ search: 'today', folder: 'f1' }), 0, today)
    ).toMatchObject({
      title: 'Nothing in this folder matches “today”',
      action: 'Filter by Today',
    })
  })

  it('leaves a named filter out where it has no files either', () => {
    const [today] = suggestFilters('today', view(), context, now, 1)
    // Counted, and it has files in this view: still the way out.
    expect(
      nothingMatches(view({ search: 'today', folder: 'f1' }), 0, today, {
        named: 3,
      }).action
    ).toBe('Filter by Today')
    // No file from today in this folder: the ordinary way out instead.
    expect(
      nothingMatches(view({ search: 'today', folder: 'f1' }), 0, today, {
        library: 2,
        named: 0,
      })
    ).toEqual({
      title: 'Nothing in this folder matches “today”',
      action: 'Search all files',
      changes: { ...NO_FILTERS, folder: null },
    })
    // And none anywhere, with no file called that: the words go.
    expect(
      nothingMatches(view({ search: 'today' }), 0, today, { named: 0 })
    ).toEqual({
      title: 'No files match “today”',
      action: 'Clear search',
      changes: { search: '' },
    })
  })

  it('clears words that match nothing in the whole library, whatever else is on', () => {
    // Clearing the filter or leaving the folder would find nothing either.
    const nowhere = { library: 0 }
    const cleared = {
      title: 'No files match “zebra”',
      action: 'Clear search',
      changes: { search: '' },
    }
    expect(
      nothingMatches(
        view({ search: 'zebra', tag: 't1' }),
        1,
        undefined,
        nowhere
      )
    ).toEqual(cleared)
    expect(
      nothingMatches(
        view({ search: 'zebra', folder: 'f1' }),
        0,
        undefined,
        nowhere
      )
    ).toEqual(cleared)
    expect(
      nothingMatches(
        view({ search: 'zebra', folder: UNFILED, types: ['image/png'] }),
        1,
        undefined,
        { library: 0, folder: 0 }
      )
    ).toEqual(cleared)
    // Words that are a filter's name still become the filter.
    const [today] = suggestFilters('today', view(), context, now, 1)
    expect(
      nothingMatches(view({ search: 'today', tag: 't1' }), 1, today, nowhere)
    ).toMatchObject({
      title: 'No files match “today”',
      action: 'Filter by Today',
    })
    // Filters alone have no words to clear.
    expect(
      nothingMatches(view({ types: ['image/png'] }), 1, undefined, nowhere)
        .action
    ).toBe('Clear filter')
  })

  it('leaves a folder whose filters aren’t what hides the match', () => {
    const narrowed = view({
      search: 'canyon',
      folder: 'f1',
      types: ['image/png'],
    })
    // The folder has a match with the filter off: the filter goes, the
    // folder stays.
    expect(
      nothingMatches(narrowed, 1, undefined, { library: 4, folder: 2 })
    ).toMatchObject({
      title: 'No files match “canyon” with this filter',
      action: 'Clear filter',
      changes: NO_FILTERS,
    })
    // It has none: only every file has one, so both go.
    const everywhere = nothingMatches(narrowed, 1, undefined, {
      library: 4,
      folder: 0,
    })
    expect(everywhere).toMatchObject({
      title: 'Nothing in this folder matches “canyon”',
      action: 'Search all files',
      changes: { ...NO_FILTERS, folder: null },
    })
    expect(everywhere.changes).not.toHaveProperty('search')
    expect(
      nothingMatches({ ...narrowed, folder: UNFILED }, 1, undefined, {
        library: 4,
        folder: 0,
      }).title
    ).toBe('No unfiled files match “canyon”')
    // Not counted (yet, or the count failed): the nearest change.
    expect(nothingMatches(narrowed, 1).action).toBe('Clear filter')
    expect(nothingMatches(narrowed, 1, undefined, { library: 4 }).action).toBe(
      'Clear filter'
    )
  })

  it('says only what found nothing and the one way out', () => {
    expect(
      Object.keys(nothingMatches(view({ search: 'canyon' }), 0)).sort()
    ).toEqual(['action', 'changes', 'title'])
  })

  it('names filters alone, one or several', () => {
    expect(nothingMatches(view({ types: ['image/png'] }), 1)).toMatchObject({
      title: 'No files match this filter',
      action: 'Clear filter',
      changes: NO_FILTERS,
    })
    expect(
      nothingMatches(view({ types: ['image/png'], tag: 't1' }), 2).title
    ).toBe('No files match these filters')
  })
})

describe('the types a filter can name', () => {
  it('are the account’s and the ones a view has chosen', () => {
    expect(knownFileTypes(['image/jpeg', 'video/webm'])).toEqual([
      'image/jpeg',
      'video/webm',
    ])
    expect(knownFileTypes(['image/jpeg'], ['image/jpeg', 'image/png'])).toEqual(
      ['image/jpeg', 'image/png']
    )
    // A list that didn't load, or isn't one, leaves the chosen types.
    expect(knownFileTypes(undefined, ['image/png'])).toEqual(['image/png'])
    expect(knownFileTypes(['image/png', 7, null])).toEqual(['image/png'])
  })

  it('keep a type chosen from an old address a whole kind’s part', () => {
    // A bookmark for JPEG and PNG, opened after the last PNG was deleted.
    const chosen = view({ types: ['image/jpeg', 'image/png'] })
    const known = {
      tags: [],
      fileTypes: knownFileTypes(['image/jpeg'], chosen.types),
    }
    // Both types are still all of Images: one token, as the panel shows it.
    expect(
      filterTokens(chosen, known, now).map((token) => token.label)
    ).toEqual(['Images'])
    // So typed words can narrow the kind to JPEG, as the panel can.
    const [jpeg] = suggestFilters('jpeg', chosen, known, now)
    expect(jpeg).toMatchObject({ label: 'JPEG', kind: 'type' })
    expect(jpeg.apply).toEqual({ types: ['image/jpeg'] })
    // With the account's types alone, JPEG would be all of Images already.
    expect(
      suggestFilters(
        'jpeg',
        chosen,
        { tags: [], fileTypes: ['image/jpeg'] },
        now
      )
    ).toEqual([])
  })
})

describe('searchPrompt', () => {
  it('names what the field searches', () => {
    expect(searchPrompt(null)).toBe('Search your files')
    expect(searchPrompt(UNFILED)).toBe('Search unfiled files')
    expect(searchPrompt('f1', 'Wallpapers')).toBe('Search in Wallpapers')
  })

  it('doesn’t call a folder the whole library before its name is in', () => {
    expect(searchPrompt('f1')).toBe('Search')
  })
})
