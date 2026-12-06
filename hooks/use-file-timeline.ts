import { useCallback, useLayoutEffect, useRef, useState } from 'react'

import type { FileType } from '@/types/components/file'

import { apiRequest } from '@/lib/client/request'
import {
  type FileTimeline,
  type LibraryFilters,
  listQuery,
  timelineWindow,
} from '@/lib/library/contract'
import {
  TIMELINE_CACHE_PAGES,
  TIMELINE_PAGE_SIZE,
  bucketAt,
  timelinePage,
} from '@/lib/library/timeline-layout'
import {
  recallTimeline,
  rememberTimeline,
  sameTimeline,
} from '@/lib/library/timeline-memory'

/** The library moved under a page: it no longer holds the files it should. */
class LibraryMoved extends Error {
  constructor() {
    super('The library changed. Refresh to continue.')
  }
}

/** One page of a timeline's files, or `LibraryMoved` if the library moved under it. */
async function readPage(
  filters: LibraryFilters,
  timeline: FileTimeline,
  { bucket, page }: ReturnType<typeof timelinePage>,
  signal: AbortSignal
) {
  const request = timelineWindow(
    filters,
    timeline,
    bucket,
    page,
    TIMELINE_PAGE_SIZE
  )
  const files = await apiRequest<unknown>(`/api/files?${request.query}`, {
    signal,
  })
  if (!Array.isArray(files) || files.length !== request.length)
    throw new LibraryMoved()
  return files as FileType[]
}

export function useFileTimeline(
  filters: LibraryFilters,
  refreshKey: number,
  scope: string | null
) {
  const [result, setResult] = useState<{
    key: string
    data: FileTimeline
    generation: number
  } | null>(null)
  const [errorKey, setErrorKey] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const pages = useRef(new Map<string, FileType[]>())
  const failures = useRef(new Set<string>())
  const pending = useRef(new Map<string, AbortController>())
  const generation = useRef(0)
  const requiredKeys = useRef(new Set<string>())
  // Pages drawn from a view kept since the last visit, read again once the
  // timeline confirms nothing moved.
  const stalePages = useRef(new Set<string>())
  // The timeline on screen for the current result, kept when it's left.
  const shown = useRef<FileTimeline | null>(null)
  // The files last asked for: the ones on screen. The grid first asks a
  // moment after it's drawn; `screenKnown` resolves then.
  const onScreen = useRef<number[] | null>(null)
  const screenKnown = useRef<(() => void) | null>(null)
  const currentFilters = useRef(filters)
  useLayoutEffect(() => {
    currentFilters.current = filters
  }, [filters])
  const query = listQuery(filters).toString()
  const grouping = filters.groupBy
  // Legacy page links still restore their position when browser history changes
  // only page or limit. A fresh result remounts the virtual viewport at that
  // anchor.
  const resultKey = JSON.stringify([
    scope,
    query,
    grouping,
    filters.page,
    filters.limit,
    refreshKey,
  ])
  // A view kept from the last visit is found again by everything but the
  // refresh count: a refresh redraws in place rather than from nothing.
  const memoryKey = JSON.stringify([
    scope,
    query,
    grouping,
    filters.page,
    filters.limit,
  ])
  // Set when each result's effect starts; cleared when it ends.
  const currentKey = useRef<string | null>(resultKey)
  const timeline = scope && result?.key === resultKey ? result.data : null
  const error = !!scope && errorKey === resultKey

  // Before paint, so a kept view is drawn on the first frame, not after a
  // frame of loading cards.
  useLayoutEffect(() => {
    const controller = new AbortController()
    const activeRequests = pending.current
    const cachedPages = pages.current
    const failedPages = failures.current
    const stale = stalePages.current
    const started = ++generation.current
    currentKey.current = resultKey
    activeRequests.forEach((request) => request.abort())
    activeRequests.clear()
    cachedPages.clear()
    failedPages.clear()
    stale.clear()
    requiredKeys.current.clear()
    shown.current = null
    onScreen.current = null
    screenKnown.current = null
    const kept = scope ? recallTimeline(memoryKey) : null
    if (kept) {
      kept.pages.forEach((files, key) => cachedPages.set(key, files))
      shown.current = kept.data
      setResult({ key: resultKey, data: kept.data, generation: started })
    }
    const params = new URLSearchParams(query)
    params.set('groupBy', grouping)
    params.set('timezone', Intl.DateTimeFormat().resolvedOptions().timeZone)
    if (scope)
      void apiRequest<FileTimeline>(`/api/files/timeline?${params}`, {
        signal: controller.signal,
      })
        .then((data) => {
          if (
            controller.signal.aborted ||
            generation.current !== started ||
            currentKey.current !== resultKey
          )
            return
          if (kept && sameTimeline(kept.data, data)) {
            // The same counts in the same places: the kept cards stay, and
            // each page is read again as it's shown, as of this timeline, to
            // catch a file replaced by another, a rename and the like.
            cachedPages.forEach((_, key) => stale.add(key))
            shown.current = data
            setResult({ key: resultKey, data, generation: started })
            return
          }
          const adopt = (fresh: Map<string, FileType[]>) => {
            if (
              controller.signal.aborted ||
              generation.current !== started ||
              currentKey.current !== resultKey
            )
              return
            activeRequests.forEach((request) => request.abort())
            activeRequests.clear()
            cachedPages.clear()
            fresh.forEach((files, key) => cachedPages.set(key, files))
            failedPages.clear()
            stale.clear()
            shown.current = data
            setResult({ key: resultKey, data, generation: started })
          }
          if (!kept) return adopt(new Map())
          // The library moved since the kept view: it stays until the files
          // on screen have loaded in their new places, then both swap at once.
          const pagesOnScreen = () =>
            new Map(
              (onScreen.current ?? [])
                .filter((index) => index < data.total)
                .map((index) => {
                  const page = timelinePage(
                    bucketAt(data.buckets, index),
                    index
                  )
                  return [page.key, page] as const
                })
            )
          const known = onScreen.current
            ? Promise.resolve()
            : new Promise<void>((resolve) => {
                screenKnown.current = resolve
                // A grid that never asks (nothing to show) doesn't hold it.
                setTimeout(resolve, 400)
              })
          void known
            .then(() =>
              Promise.all(
                [...pagesOnScreen().values()].map((page) =>
                  readPage(
                    currentFilters.current,
                    data,
                    page,
                    controller.signal
                  ).then((files) => [page.key, files] as const)
                )
              )
            )
            .then(
              (pages) => adopt(new Map(pages)),
              // Without them, the new view loads its pages as usual.
              () => adopt(new Map())
            )
        })
        .catch(() => {
          if (
            !controller.signal.aborted &&
            generation.current === started &&
            currentKey.current === resultKey &&
            // A kept view stays on screen when it can't be checked.
            !kept
          )
            setErrorKey(resultKey)
        })
    return () => {
      if (scope && shown.current)
        rememberTimeline(memoryKey, {
          scope,
          data: shown.current,
          pages: new Map(cachedPages),
        })
      shown.current = null
      generation.current = started + 1
      currentKey.current = null
      controller.abort()
      activeRequests.forEach((request) => request.abort())
      activeRequests.clear()
      cachedPages.clear()
      failedPages.clear()
      stale.clear()
      requiredKeys.current.clear()
      // The next result starts empty, even if it has this one's key again.
      setResult(null)
      setErrorKey(null)
    }
  }, [query, grouping, refreshKey, resultKey, scope, memoryKey])

  const ensureRange = useCallback(
    (indices: number[]) => {
      if (
        !timeline ||
        currentKey.current !== resultKey ||
        generation.current !== result?.generation
      )
        return
      const required = new Map(
        indices
          .filter(
            (index) =>
              Number.isSafeInteger(index) &&
              index >= 0 &&
              index < timeline.total
          )
          .map((index) => {
            const request = timelinePage(
              bucketAt(timeline.buckets, index),
              index
            )
            return [request.key, request] as const
          })
      )
      requiredKeys.current = new Set(required.keys())
      onScreen.current = indices
      screenKnown.current?.()
      screenKnown.current = null
      // Rapid scrubbing never queues an account's worth of abandoned requests.
      pending.current.forEach((request, key) => {
        if (!required.has(key)) {
          request.abort()
          pending.current.delete(key)
        }
      })
      required.forEach(({ key, bucket, page }) => {
        const cached = pages.current.get(key)
        if (cached) {
          pages.current.delete(key)
          pages.current.set(key, cached)
          if (!stalePages.current.has(key)) return
        }
        if (
          pending.current.has(key) ||
          failures.current.has(key) ||
          pending.current.size >= 4
        )
          return
        const controller = new AbortController()
        const started = generation.current
        pending.current.set(key, controller)
        void readPage(
          filters,
          timeline,
          { key, bucket, page },
          controller.signal
        )
          .then((files) => {
            if (
              controller.signal.aborted ||
              generation.current !== started ||
              currentKey.current !== resultKey
            )
              return
            stalePages.current.delete(key)
            pages.current.set(key, files)
            while (pages.current.size > TIMELINE_CACHE_PAGES) {
              const evict = [...pages.current.keys()].find(
                (entry) => !requiredKeys.current.has(entry)
              )
              if (!evict) break
              pages.current.delete(evict)
            }
          })
          .catch((failure: unknown) => {
            if (
              controller.signal.aborted ||
              generation.current !== started ||
              currentKey.current !== resultKey
            )
              return
            // A kept page that couldn't be read again (a dropped connection)
            // stays as it was; one the library moved under goes.
            if (stalePages.current.delete(key) && pages.current.has(key)) {
              if (!(failure instanceof LibraryMoved)) return
              pages.current.delete(key)
            }
            failures.current.add(key)
          })
          .finally(() => {
            if (pending.current.get(key) === controller)
              pending.current.delete(key)
            if (
              !controller.signal.aborted &&
              generation.current === started &&
              currentKey.current === resultKey
            )
              setRevision((value) => value + 1)
          })
      })
    },
    [timeline, filters, resultKey, result?.generation]
  )

  const getFile = useCallback(
    (index: number) => {
      if (
        !timeline ||
        currentKey.current !== resultKey ||
        generation.current !== result?.generation
      )
        return undefined
      const bucket = bucketAt(timeline.buckets, index)
      const { key } = timelinePage(bucket, index)
      return pages.current.get(key)?.[
        (index - bucket.offset) % TIMELINE_PAGE_SIZE
      ]
    },
    [timeline, resultKey, result?.generation]
  )
  const hasFailed = useCallback(
    (index: number) => {
      if (
        !timeline ||
        currentKey.current !== resultKey ||
        generation.current !== result?.generation
      )
        return false
      return failures.current.has(
        timelinePage(bucketAt(timeline.buckets, index), index).key
      )
    },
    [timeline, resultKey, result?.generation]
  )
  const retry = useCallback(() => {
    if (!scope || currentKey.current !== resultKey) return
    failures.current.clear()
    setRevision((value) => value + 1)
  }, [scope, resultKey])

  return {
    timeline,
    error,
    isLoading: !!scope && !timeline && !error,
    revision,
    getFile,
    hasFailed,
    ensureRange,
    retry,
  }
}
