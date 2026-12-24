import { useState } from 'react'

import { keepPreviousData } from '@tanstack/react-query'

import { useAccountQuery } from './use-account-query'

/**
 * One page of the account data at `path`. Other `filters` start again on
 * page 1, and the page before stays in `data` while the next one loads.
 */
export function usePagedQuery<T>(
  name: string,
  path: string,
  filters: Record<string, string>,
  { whole }: { whole?: boolean } = {}
) {
  const query = new URLSearchParams(filters).toString()
  const [at, setAt] = useState({ query, page: 1 })
  if (at.query !== query) setAt({ query, page: 1 })
  const page = at.query === query ? at.page : 1
  const result = useAccountQuery<T>(name, `${path}?page=${page}&${query}`, {
    // Offline, it fails now and can be tried again instead of waiting.
    networkMode: 'always',
    retry: false,
    placeholderData: keepPreviousData,
    whole,
  })
  return { ...result, showPage: (page: number) => setAt({ query, page }) }
}
