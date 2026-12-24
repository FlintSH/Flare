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
 * How many files the words match, in the part of the library `view` narrows
 * to. The endpoint that fills the grid answers, so the count is the grid's.
 * `total` stays undefined when it couldn't be read.
 */
export function useMatchCount(
  words: string,
  view: Partial<LibraryFilters> | null,
  enabled: boolean
) {
  const { data, isLoading } = useAccountQuery<FileTimeline>(
    LIBRARY_LISTS.matchCounts,
    `/api/files/timeline?${listQuery({ ...EVERY_FILE, ...view, search: words })}`,
    { retry: false, enabled }
  )
  return { total: data?.total, counting: isLoading }
}
