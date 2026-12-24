import { useQueryClient } from '@tanstack/react-query'

import type { ShortLink } from '@/lib/links/url'

import {
  accountKey,
  useAccountQuery,
  useAccountRefresh,
  useSessionScope,
} from '@/hooks/use-account-query'

const NAME = 'short-links'
const LIST = '/api/urls'

/** The account's short links, or only the one with `id`. */
export function useLinks(id?: string) {
  const path = id ? `${LIST}?${new URLSearchParams({ id })}` : LIST
  const client = useQueryClient()
  const scope = useSessionScope()
  const query = useAccountQuery<{ urls?: ShortLink[] }>(NAME, path, {
    retry: false,
    // One link is read anew each time: it may be deleted by then.
    ...(id && { gcTime: 0 }),
  })
  const refresh = useAccountRefresh(NAME)
  return {
    query,
    links: query.data?.urls ?? [],
    /** Shows a change here at once, then reads the links again everywhere. */
    change: (update: (links: ShortLink[]) => ShortLink[]) => {
      client.setQueryData<{ urls?: ShortLink[] }>(
        accountKey(NAME, scope, path),
        (data) => ({ urls: update(data?.urls ?? []) })
      )
      void refresh()
    },
    /** Reads the list again after its link was deleted here. */
    refreshList: () =>
      void client.invalidateQueries({
        queryKey: accountKey(NAME, scope, LIST),
      }),
  }
}
