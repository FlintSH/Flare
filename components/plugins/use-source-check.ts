import { useEffect, useState } from 'react'

import { RefusedRequest, apiRequest } from '@/lib/client/request'
import type { Inspected } from '@/lib/plugins/install'
import type { PluginManifest } from '@/lib/plugins/manifest'

import { errorWords } from './source-check'

const CHECK_AFTER_MS = 500

export const CHECK_FAILED = 'Flare couldn’t check the plugin.'

const CHECKED_TOO_OFTEN = 'Checked too often. Flare checks it again shortly.'

/** How long to wait after a 429 before checking the same code again. */
const RETRY_FALLBACK_S = 60

/** Reads the source as the editor's, without installing or running it. */
export function inspectSource(
  source: string,
  pluginId: string | null,
  signal?: AbortSignal
) {
  return apiRequest<Inspected>('/api/plugins/inspect', {
    body: { source, from: 'editor', ...(pluginId && { pluginId }) },
    signal,
    fallback: CHECK_FAILED,
  })
}

/**
 * Flare reads the source a moment after typing stops. Checked too often
 * (429), it waits until the server's `Retry-After` has passed and reads
 * the code as it is then, so finished code can still be sent without
 * another change. The limit is the account's, so an edit meanwhile waits
 * too rather than being refused.
 */
export function useSourceCheck(source: string, pluginId: string | null) {
  const [checked, setChecked] = useState<{
    source: string
    result: Inspected
  } | null>(null)
  // The last manifest Flare could read, so Try it keeps its place while
  // the code has problems.
  const [readable, setReadable] = useState<PluginManifest | null>(null)
  const [checkError, setCheckError] = useState('')
  // When the server lets this account check again, after a 429.
  const [limitedUntil, setLimitedUntil] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const wait = Math.max(CHECK_AFTER_MS, limitedUntil - Date.now())
    const timer = window.setTimeout(() => {
      inspectSource(source, pluginId, controller.signal)
        .then((result) => {
          setChecked({ source, result })
          if (result.ok) setReadable(result.review.manifest)
          setCheckError('')
        })
        .catch((failure: unknown) => {
          if (controller.signal.aborted) return
          if (failure instanceof RefusedRequest && failure.status === 429) {
            setCheckError(CHECKED_TOO_OFTEN)
            const seconds = failure.retryAfter ?? RETRY_FALLBACK_S
            setLimitedUntil(Date.now() + seconds * 1000)
            return
          }
          setCheckError(errorWords(failure, CHECK_FAILED))
        })
    }, wait)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [source, pluginId, limitedUntil])

  return { checked, setChecked, readable, checkError, setCheckError }
}
