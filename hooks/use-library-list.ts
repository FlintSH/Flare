'use client'

import { useCallback, useLayoutEffect, useRef } from 'react'

import { useQueryClient } from '@tanstack/react-query'

import { type LibraryList, libraryChanged } from '@/lib/library/changes'
import { nameKey } from '@/lib/library/normalize'

import {
  accountKey,
  useAccountQuery,
  useSessionScope,
} from '@/hooks/use-account-query'
import { useRequestLifetime } from '@/hooks/use-request-lifetime'

/**
 * A list drawn from the library, such as its tags, for the signed-in session.
 * `changed()` shows a change to the library everywhere and resolves once the
 * lists have loaded again. `add()` puts an item just made into the list as
 * it is held, in its place by name, so the item is there even if that load
 * fails. None of them acts after the session or the component using them
 * has gone.
 */
export function useLibraryList<T extends { id: string; name: string }>(
  name: LibraryList,
  path: string
) {
  const client = useQueryClient()
  const lifetime = useRequestLifetime()
  const scope = useSessionScope()
  const query = useAccountQuery<T[]>(name, path)
  const scopeKey = scope?.key
  const currentScope = useRef(scopeKey)
  // Updated once a render commits, before any action can run.
  useLayoutEffect(() => {
    currentScope.current = scopeKey
  }, [scopeKey])
  const live = useCallback(
    () =>
      !!scope &&
      currentScope.current === scope.key &&
      !lifetime.current.signal.aborted,
    [scope, lifetime]
  )
  const refetch = query.refetch
  const reload = useCallback(async () => {
    if (live()) return refetch()
  }, [live, refetch])
  const add = useCallback(
    (item: T) => {
      if (!live()) return
      client.setQueryData<T[]>(accountKey(name, scope, path), (items) => {
        if (!items || items.some(({ id }) => id === item.id)) return items
        // In its place by name, where the list has it once it loads again.
        const key = nameKey(item.name)
        const at = items.findIndex(
          (held) => nameKey(held.name).localeCompare(key) > 0
        )
        return at < 0
          ? [...items, item]
          : [...items.slice(0, at), item, ...items.slice(at)]
      })
    },
    [client, live, name, path, scope]
  )
  return {
    items: scope ? (query.data ?? []) : [],
    loading: !!scope && query.isPending,
    error: !!scope && query.isError,
    reload,
    changed: () => (live() ? libraryChanged(client) : Promise.resolve()),
    add,
  }
}
