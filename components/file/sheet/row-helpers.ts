import { formatDistanceToNowStrict } from 'date-fns'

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
