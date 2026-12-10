'use client'

import { apiRequest } from '@/lib/client/request'
import { LIBRARY_LISTS } from '@/lib/library/changes'
import type { TagView } from '@/lib/tags/schema'

import { useLibraryList } from '@/hooks/use-library-list'

/** What a tag request that gives no reason fails with. */
export const TAG_REQUEST_FAILED = 'Couldn’t update tags. Please try again.'

export function useTags() {
  const { items, ...list } = useLibraryList<TagView>(
    LIBRARY_LISTS.tags,
    '/api/tags'
  )
  return { tags: items, ...list }
}

/**
 * Makes a tag with this name. The lists show it once `add()` or `changed()`
 * runs.
 */
export function createTag(name: string, signal?: AbortSignal) {
  return apiRequest<TagView>('/api/tags', {
    body: { name },
    signal,
    fallback: TAG_REQUEST_FAILED,
  })
}
