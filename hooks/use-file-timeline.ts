import { useCallback, useEffect, useRef, useState } from 'react'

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
  // Set when each result's effect starts; cleared when it ends.
  const currentKey = useRef<string | null>(resultKey)
  const timeline = scope && result?.key === resultKey ? result.data : null
  const error = !!scope && errorKey === resultKey

  useEffect(() => {
    const controller = new AbortController()
    const activeRequests = pending.current
    const cachedPages = pages.current
    const failedPages = failures.current
    const started = ++generation.current
    currentKey.current = resultKey
    activeRequests.forEach((request) => request.abort())
    activeRequests.clear()
    cachedPages.clear()
    failedPages.clear()
    requiredKeys.current.clear()
    const params = new URLSearchParams(query)
    params.set('groupBy', grouping)
    params.set('timezone', Intl.DateTimeFormat().resolvedOptions().timeZone)
    if (scope)
      void apiRequest<FileTimeline>(`/api/files/timeline?${params}`, {
        signal: controller.signal,
      })
        .then((data) => {
          if (
            !controller.signal.aborted &&
            generation.current === started &&
            currentKey.current === resultKey
          )
            setResult({ key: resultKey, data, generation: started })
        })
        .catch(() => {
          if (
            !controller.signal.aborted &&
            generation.current === started &&
            currentKey.current === resultKey
          )
            setErrorKey(resultKey)
        })
    return () => {
      generation.current = started + 1
      currentKey.current = null
      controller.abort()
      activeRequests.forEach((request) => request.abort())
      activeRequests.clear()
      cachedPages.clear()
      failedPages.clear()
      requiredKeys.current.clear()
      // The next result starts empty, even if it has this one's key again.
      setResult(null)
      setErrorKey(null)
    }
  }, [query, grouping, refreshKey, resultKey, scope])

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
          return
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
        const pageRequest = timelineWindow(
          filters,
          timeline,
          bucket,
          page,
          TIMELINE_PAGE_SIZE
        )
        void apiRequest<unknown>(`/api/files?${pageRequest.query}`, {
          signal: controller.signal,
        })
          .then((files) => {
            if (
              controller.signal.aborted ||
              generation.current !== started ||
              currentKey.current !== resultKey
            )
              return
            if (!Array.isArray(files) || files.length !== pageRequest.length)
              throw new Error('The library changed. Refresh to continue.')
            pages.current.set(key, files)
            while (pages.current.size > TIMELINE_CACHE_PAGES) {
              const evict = [...pages.current.keys()].find(
                (entry) => !requiredKeys.current.has(entry)
              )
              if (!evict) break
              pages.current.delete(evict)
            }
          })
          .catch(() => {
            if (
              !controller.signal.aborted &&
              generation.current === started &&
              currentKey.current === resultKey
            )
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
