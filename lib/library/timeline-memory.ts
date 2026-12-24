import type { FileType } from '@/types/components/file'

import { type FileTimeline, TIMEZONE_COOKIE } from '@/lib/library/contract'

/** A library view left recently: its timeline and the pages it had loaded. */
export interface RememberedTimeline {
  scope: string
  data: FileTimeline
  pages: Map<string, FileType[]>
  at: number
  /** Read with the page itself rather than on an earlier visit here. */
  fromPage?: boolean
}

/** How many views are kept, and for how long, after the library unmounts. */
const VIEWS = 4
const KEPT_FOR = 5 * 60 * 1000

const views = new Map<string, RememberedTimeline>()

/**
 * Keeps a view the library is leaving, so coming back draws it at once while
 * Flare checks it. Only the newest views of one session are kept.
 */
export function rememberTimeline(
  key: string,
  view: Omit<RememberedTimeline, 'at'>
) {
  for (const [other, kept] of views)
    if (kept.scope !== view.scope) views.delete(other)
  views.delete(key)
  views.set(key, { ...view, at: Date.now() })
  while (views.size > VIEWS) views.delete(views.keys().next().value!)
}

/**
 * Keeps the view the server sent with the page, so its cards draw on the
 * first frame. The server groups it in the zone it was last told of, or in
 * UTC, and hears of this one here. Without headings it shows the
 * same files in the same order in any zone, and the library's own read
 * swaps in unseen. With week, month or year headings another zone would
 * show wrong ones until that read regrouped them, so there it isn't kept
 * and the library reads its files in its own zone.
 */
export function rememberServerTimeline(
  key: string,
  view: Omit<RememberedTimeline, 'at'>,
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
): boolean {
  if (view.data.timezone !== timeZone) {
    document.cookie = `${TIMEZONE_COOKIE}=${timeZone}; Path=/dashboard; Max-Age=31536000; SameSite=Lax`
    if (view.data.groupBy !== 'none') return false
  }
  rememberTimeline(key, { ...view, fromPage: true })
  return true
}

/** The view kept for `key`, unless it's too old to show. */
export function recallTimeline(key: string) {
  const view = views.get(key)
  if (!view) return null
  if (Date.now() - view.at > KEPT_FOR) {
    views.delete(key)
    return null
  }
  return view
}

/**
 * Forgets kept views: those of other sessions once `scope` is the only one
 * signed in here, or every one. A change to the library needn't: a kept view
 * is checked before anything is done with it.
 */
export function forgetTimelines(scope?: string | null) {
  for (const [key, view] of views)
    if (scope === undefined || view.scope !== scope) views.delete(key)
}

/** Whether two timelines put the same number of files in the same places. */
export function sameTimeline(a: FileTimeline, b: FileTimeline) {
  return (
    a.total === b.total &&
    a.groupBy === b.groupBy &&
    a.timezone === b.timezone &&
    JSON.stringify(a.buckets) === JSON.stringify(b.buckets)
  )
}
