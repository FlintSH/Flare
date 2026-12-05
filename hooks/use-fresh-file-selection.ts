import { useCallback, useEffect, useRef, useState } from 'react'

import type { FileType } from '@/types/components/file'

import { apiRequest } from '@/lib/client/request'
import { BATCH_LIMIT } from '@/lib/library/contract'

/** The selected files as the server has them now, in the selection's order. */
async function fetchFreshFiles(files: FileType[], signal: AbortSignal) {
  const params = new URLSearchParams({
    ids: files.map((file) => file.id).join(','),
    limit: String(BATCH_LIMIT),
  })
  const answer = await apiRequest<unknown>(`/api/files?${params}`, {
    signal,
    fallback: 'Couldn’t refresh selected files. Please try again.',
  })
  const fresh: FileType[] = Array.isArray(answer) ? answer : []
  const byId = new Map(fresh.map((file) => [file.id, file]))
  if (
    fresh.length !== files.length ||
    byId.size !== files.length ||
    files.some((file) => !byId.has(file.id))
  )
    throw new Error(
      'Some selected files are no longer available. Clear your selection and choose the files again.'
    )
  return files.map((file) => byId.get(file.id)!)
}

/** Resolve retained IDs again before bulk dialogs interpret mutable metadata. */
export function useFreshFileSelection(files: FileType[], scope: unknown) {
  const [loading, setLoading] = useState(false)
  const active = useRef<AbortController | null>(null)
  const key = JSON.stringify([scope, files.map((file) => file.id)])
  // Set when this selection's effect starts; cleared when it ends.
  const currentKey = useRef<string | null>(key)

  useEffect(() => {
    currentKey.current = key
    return () => {
      currentKey.current = null
      active.current?.abort()
      active.current = null
      // A refresh for this selection no longer applies to the next one.
      setLoading(false)
    }
  }, [key])

  const refresh = useCallback(async () => {
    if (currentKey.current !== key) return null
    active.current?.abort()
    const controller = new AbortController()
    active.current = controller
    setLoading(true)
    const stale = () => controller.signal.aborted || currentKey.current !== key
    return fetchFreshFiles(files, controller.signal)
      .then(
        (fresh) => (stale() ? null : fresh),
        (error: unknown) => {
          if (stale()) return null
          throw error
        }
      )
      .finally(() => {
        if (active.current === controller) {
          active.current = null
          if (!stale()) setLoading(false)
        }
      })
  }, [files, key])

  /**
   * Whether the selection this `refresh` belongs to is still the one on
   * screen: the same files in the same library and filters. For work that
   * finishes after `refresh` has answered.
   */
  const isCurrent = useCallback(() => currentKey.current === key, [key])

  return { refresh, isCurrent, loading }
}
