'use client'

import { LIBRARY_LISTS } from '@/lib/library/changes'
import {
  type FileTimeline,
  type LibraryFilters,
  listQuery,
  readLibraryFilters,
} from '@/lib/library/contract'

import { useAccountQuery } from '@/hooks/use-account-query'

const EVERY_FILE = readLibraryFilters(new URLSearchParams())

/**
 * How many files the words match, in a view of the library or (with no view)
 * in all of it. The endpoint that fills the grid answers, so the count is the
 * grid's own: any words it takes, matched the way it matches them. A change
 * to the library counts again. `total` is undefined until the answer is in,
 * and stays so when it couldn't be read.
 */
export function useMatchCount(
  words: string,
  view: LibraryFilters | null,
  enabled: boolean
) {
  const { data, isLoading } = useAccountQuery<FileTimeline>(
    LIBRARY_LISTS.matchCounts,
    `/api/files/timeline?${listQuery({ ...(view ?? EVERY_FILE), search: words })}`,
    { retry: false, enabled }
  )
  return { total: data?.total, counting: isLoading }
}
