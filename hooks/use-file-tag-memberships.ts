'use client'

import { useEffect, useRef, useState } from 'react'

import { RefusedRequest, apiRequest } from '@/lib/client/request'
import { BATCH_LIMIT } from '@/lib/library/contract'

import { TAG_REQUEST_FAILED } from '@/hooks/use-tags'

type Tag = { id: string; name: string }
export type FileTagMembership = { id: string; tags: Tag[] }
type MembershipState = {
  key: string
  files: FileTagMembership[] | null
  error: string
}

const unavailable =
  'One or more files are no longer available. Close this dialog and reselect your files.'
const loadFailed =
  'Couldn’t load current file tags. Try again, or close this dialog and reselect your files.'

/** The selection's current tags, or the message to show instead. */
async function loadMemberships(
  ids: string[],
  signal: AbortSignal
): Promise<Omit<MembershipState, 'key'>> {
  const wanted = new Set(ids)
  try {
    const params = new URLSearchParams({ fileIds: ids.join(',') })
    const { files } = await apiRequest<{ files?: FileTagMembership[] }>(
      `/api/files/tags?${params}`,
      { signal }
    )
    if (
      Array.isArray(files) &&
      files.length === ids.length &&
      new Set(files.map((file) => file.id)).size === ids.length &&
      files.every((file) => wanted.has(file.id) && Array.isArray(file.tags))
    )
      return { files, error: '' }
    return { files: null, error: unavailable }
  } catch (error) {
    return {
      files: null,
      error:
        error instanceof RefusedRequest && error.status === 404
          ? unavailable
          : loadFailed,
    }
  }
}

/** A dialog-scoped snapshot; retained grid cards are not tag membership caches. */
export function useFileTagMemberships(fileIds: string[]) {
  const valid = fileIds.length > 0 && fileIds.length <= BATCH_LIMIT
  // Primitive identity prevents grid refreshes and onChanged from refetching.
  const key = valid ? JSON.stringify([...new Set(fileIds)].sort()) : ''
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<MembershipState>({
    key: '',
    files: null,
    error: '',
  })
  const active = useRef<{ key: string; controller: AbortController } | null>(
    null
  )

  useEffect(() => {
    if (!key) return
    const ids: string[] = JSON.parse(key)
    const controller = new AbortController()
    const request = { key, controller }
    active.current = request
    let cancelled = false
    void loadMemberships(ids, controller.signal).then((loaded) => {
      if (!cancelled && active.current === request) setState({ key, ...loaded })
    })
    return () => {
      cancelled = true
      controller.abort()
      if (active.current === request) active.current = null
      // Leaving this selection (or reloading it) forgets its snapshot, so a
      // selection shown again loads afresh.
      setState({ key: '', files: null, error: '' })
    }
  }, [key, attempt])

  const files = state.key === key ? state.files : null
  const error = !valid
    ? `Choose between 1 and ${BATCH_LIMIT} files, then reopen tags.`
    : state.key === key
      ? state.error
      : ''

  const request = active.current
  const update = async (tag: Tag, action: 'add' | 'remove') => {
    if (!files || !request || request.key !== key || active.current !== request)
      return null
    try {
      await apiRequest('/api/files/tags', {
        method: 'PATCH',
        body: {
          fileIds: files.map((file) => file.id),
          tagId: tag.id,
          action,
        },
        signal: request.controller.signal,
        fallback: TAG_REQUEST_FAILED,
      })
    } catch (error) {
      if (request.controller.signal.aborted || active.current !== request)
        return null
      throw error
    }
    if (request.controller.signal.aborted || active.current !== request)
      return null
    const next = files.map((file) => ({
      id: file.id,
      tags:
        action === 'remove'
          ? file.tags.filter((item) => item.id !== tag.id)
          : [...file.tags.filter((item) => item.id !== tag.id), tag],
    }))
    setState({ key, files: next, error: '' })
    return next
  }

  return {
    files,
    error,
    loading: valid && !files && !error,
    reload: () => {
      setState({ key, files: null, error: '' })
      setAttempt((value) => value + 1)
    },
    update,
  }
}
