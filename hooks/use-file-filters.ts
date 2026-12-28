import { useEffect, useRef, useState } from 'react'

import { FILE_SHEET_PARAM, LINK_SHEET_PARAM } from '@/lib/client/file-sheet'
import {
  DEFAULT_SORT,
  type FileGrouping,
  type SortOption,
  isDateOrder,
  libraryQuery,
  librarySort,
  readLibraryFilters,
} from '@/lib/library/contract'
import type { Narrowing } from '@/lib/library/narrowing'
import { normalizeSearch } from '@/lib/router/address'
import { useRouterContext } from '@/lib/router/context'

export function useFileFilters() {
  const { searchParams, pathname, router } = useRouterContext()
  const query = searchParams.toString()
  const [filters, setFilters] = useState(() =>
    readLibraryFilters(new URLSearchParams(query))
  )
  const currentFilters = useRef(filters)

  // Browser back/forward and links to a filtered library restore the controls
  // along with the results. URL writes happen only in explicit user actions.
  useEffect(() => {
    const restored = readLibraryFilters(new URLSearchParams(query))
    if (libraryQuery(currentFilters.current) !== libraryQuery(restored)) {
      currentFilters.current = restored
      setFilters(restored)
    }
  }, [query])

  /**
   * Any change to what the library shows, from its first file. `replace`
   * keeps it in the current history step, for a change that completes the
   * one before it.
   */
  const narrow = (changes: Narrowing, replace = false) => {
    const next = { ...currentFilters.current, ...changes, page: 1 }
    const nextQuery = libraryQuery(next)
    if (nextQuery === libraryQuery(currentFilters.current)) return
    currentFilters.current = next
    setFilters(next)
    const address = (query: string) => pathname + normalizeSearch(query)
    // Words being typed replace the address in place, so Back leaves the
    // library instead of stepping through every pause. The sheets' own
    // query (`file`, `link`) isn't a filter and stays as it is.
    if (replace) {
      const kept = new URLSearchParams(window.location.search)
      const merged = new URLSearchParams(nextQuery)
      for (const key of [FILE_SHEET_PARAM, LINK_SHEET_PARAM]) {
        const value = kept.get(key)
        if (value) merged.set(key, value)
      }
      // State of our own (null), so the router takes the address in.
      window.history.replaceState(null, '', address(merged.toString()))
    } else router.push(address(nextQuery), { scroll: false })
  }

  return {
    filters,
    urlQuery: query,
    pathname,
    narrow,
    setFolder: (folder: string | null) => narrow({ folder }),
    setTag: (tag: string | null) => narrow({ tag }),
    /** The words in the search field, as they're typed. */
    setSearch: (search: string) => narrow({ search }, true),
    setSortBy: (sortBy: SortOption) =>
      narrow({
        sortBy,
        ...(!isDateOrder(librarySort(sortBy)) && { groupBy: 'none' }),
      }),
    setGroupBy: (groupBy: FileGrouping) =>
      narrow({
        groupBy,
        ...(groupBy !== 'none' &&
          !isDateOrder(librarySort(currentFilters.current.sortBy)) && {
            sortBy: DEFAULT_SORT,
          }),
      }),
  }
}
