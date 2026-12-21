import { useCallback, useEffect, useRef, useState } from 'react'

import {
  DEFAULT_SORT,
  type FileGrouping,
  type LibraryFilters,
  type SortOption,
  isDateOrder,
  libraryQuery,
  librarySort,
  readLibraryFilters,
} from '@/lib/library/contract'
import {
  usePathname,
  useRouter,
  useSearchParams,
} from '@/lib/router/navigation'

export function useFileFilters() {
  const searchParams = useSearchParams()
  const pathname = usePathname()
  const router = useRouter()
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

  const updateFilters = useCallback(
    (changes: Partial<LibraryFilters>, typing = false) => {
      const next = { ...currentFilters.current, ...changes }
      const nextQuery = libraryQuery(next)
      if (nextQuery === libraryQuery(currentFilters.current)) return
      currentFilters.current = next
      setFilters(next)
      const address = `${pathname}${nextQuery ? `?${nextQuery}` : ''}`
      // Words being typed replace the address in place, so Back leaves the
      // library instead of stepping through every pause. The sheets' own
      // query (`file`, `link`) isn't a filter and stays as it is.
      if (typing) {
        const kept = new URLSearchParams(window.location.search)
        const merged = new URLSearchParams(nextQuery)
        for (const key of ['file', 'link']) {
          const value = kept.get(key)
          if (value) merged.set(key, value)
        }
        const query = merged.toString()
        // State of our own (null), so the App Router takes the address in.
        window.history.replaceState(
          null,
          '',
          `${pathname}${query ? `?${query}` : ''}`
        )
      } else router.push(address, { scroll: false })
    },
    [pathname, router]
  )

  /**
   * Any change to what the library shows, from its first file. `replace`
   * keeps it in the current history step, for a change that completes the
   * one before it.
   */
  const narrow = useCallback(
    (changes: Partial<LibraryFilters>, replace = false) =>
      updateFilters({ ...changes, page: 1 }, replace),
    [updateFilters]
  )
  /** The words in the search field, as they're typed. */
  const setSearch = useCallback(
    (search: string) => updateFilters({ search, page: 1 }, true),
    [updateFilters]
  )
  const setTag = useCallback(
    (tag: string | null) => updateFilters({ tag, page: 1 }),
    [updateFilters]
  )
  const setFolder = useCallback(
    (folder: string | null) => updateFilters({ folder, page: 1 }),
    [updateFilters]
  )
  const setSortBy = useCallback(
    (sortBy: SortOption) =>
      updateFilters({
        sortBy,
        page: 1,
        ...(!isDateOrder(librarySort(sortBy)) && { groupBy: 'none' }),
      }),
    [updateFilters]
  )
  const setGroupBy = useCallback(
    (groupBy: FileGrouping) =>
      updateFilters({
        groupBy,
        page: 1,
        ...(groupBy !== 'none' &&
          !isDateOrder(librarySort(currentFilters.current.sortBy)) && {
            sortBy: DEFAULT_SORT,
          }),
      }),
    [updateFilters]
  )
  return {
    filters,
    urlQuery: query,
    pathname,
    narrow,
    setFolder,
    setTag,
    setSearch,
    setSortBy,
    setGroupBy,
  }
}
