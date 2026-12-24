import type { FileType } from '@/types/components/file'
import { formatDistanceToNowStrict } from 'date-fns'

import { apiRequest } from '@/lib/client/request'

/** What the sheet's rows share that isn't a component. */

export type ExpiryOutcome = 'DELETE' | 'SET_PRIVATE'

/** Esc in a field being edited closes that field, not what holds it. */
export function keepForInlineEditor(event: { target: EventTarget | null }) {
  return Boolean(
    (event.target as Element | null)?.closest?.('[data-inline-editor]')
  )
}

/** What the Expires row says for one deadline, or none. */
export function expirySummary(expires: Date | null, action: ExpiryOutcome) {
  if (!expires) return 'Never'
  return `${action === 'SET_PRIVATE' ? 'Goes private' : 'Deleted'} ${formatDistanceToNowStrict(
    expires,
    { addSuffix: true }
  )}`
}

/** Saves who can open a file, or its password; answers with what changed. */
export async function saveAccess(
  id: string,
  body: object,
  signal?: AbortSignal
): Promise<Partial<FileType>> {
  const { visibility, hasPassword } = await apiRequest<FileType>(
    `/api/files/${id}`,
    { method: 'PATCH', body, signal, fallback: 'Try again.' }
  )
  return { visibility, hasPassword }
}

/** Saves when a file expires, or that it doesn't; answers with what changed. */
export async function saveExpiry(
  id: string,
  at: Date | null,
  action: ExpiryOutcome,
  signal?: AbortSignal
): Promise<Partial<FileType>> {
  const expiresAt = at?.toISOString() ?? null
  await apiRequest(`/api/files/${id}/expiry`, {
    ...(at ? { body: { expiresAt, action } } : { method: 'DELETE' }),
    signal,
    fallback: 'Try again.',
  })
  return at
    ? { expiresAt, expiryAction: action as FileType['expiryAction'] }
    : { expiresAt }
}
