import { useQueryClient } from '@tanstack/react-query'

import { RefusedRequest, apiRequest } from '@/lib/client/request'
import { BATCH_LIMIT } from '@/lib/library/contract'

import {
  accountKey,
  useAccountQuery,
  useSessionScope,
} from '@/hooks/use-account-query'
import { TAG_REQUEST_FAILED } from '@/hooks/use-tags'

type Tag = { id: string; name: string }
export type FileTagMembership = { id: string; tags: Tag[] }
type Answer = { files?: FileTagMembership[] }

const NAME = 'file-tags'
const unavailable =
  'One or more files are no longer available. Close this dialog and reselect your files.'
const loadFailed =
  'Couldn’t load current file tags. Try again, or close this dialog and reselect your files.'

/** The answer's files, unless it leaves out or adds to the ones asked for. */
function wholeSelection(ids: string[], files?: FileTagMembership[]) {
  const wanted = new Set(ids)
  return Array.isArray(files) &&
    files.length === ids.length &&
    new Set(files.map((file) => file.id)).size === ids.length &&
    files.every((file) => wanted.has(file.id) && Array.isArray(file.tags))
    ? files
    : null
}

/** The current tags of an open dialog's selection, read when it opens. */
export function useFileTagMemberships(fileIds: string[]) {
  const client = useQueryClient()
  const scope = useSessionScope()
  const valid = fileIds.length > 0 && fileIds.length <= BATCH_LIMIT
  const ids = valid ? [...new Set(fileIds)].sort() : []
  const path = `/api/files/tags?${new URLSearchParams({ fileIds: ids.join(',') })}`
  const query = useAccountQuery<Answer>(NAME, path, {
    enabled: valid,
    retry: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  })
  // Never an earlier dialog's answer: only the one this opening asked for.
  const loading = valid && (query.isFetching || !query.isFetchedAfterMount)
  const files =
    loading || query.error ? null : wholeSelection(ids, query.data?.files)

  let error = ''
  if (!valid)
    error = `Choose between 1 and ${BATCH_LIMIT} files, then reopen tags.`
  else if (!loading && !files)
    error =
      query.error &&
      !(query.error instanceof RefusedRequest && query.error.status === 404)
        ? loadFailed
        : unavailable

  const update = async (tag: Tag, action: 'add' | 'remove') => {
    if (!files) return null
    await apiRequest('/api/files/tags', {
      method: 'PATCH',
      body: { fileIds: ids, tagId: tag.id, action },
      fallback: TAG_REQUEST_FAILED,
    })
    const next = files.map((file) => ({
      id: file.id,
      tags:
        action === 'remove'
          ? file.tags.filter((item) => item.id !== tag.id)
          : [...file.tags.filter((item) => item.id !== tag.id), tag],
    }))
    client.setQueryData<Answer>(accountKey(NAME, scope, path), { files: next })
    return next
  }

  return { files, error, loading, reload: () => void query.refetch(), update }
}
