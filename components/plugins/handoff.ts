/**
 * What one plugin page hands the next on a client navigation: a review
 * read in the Add plugin dialog or the editor, a source to open in the
 * editor, or the code left in the editor when its review opens. It lives in
 * this module, not in browser storage, so a reload or another tab starts
 * clean and a plugin's source is never written to disk.
 */
import type { PluginReview } from '@/lib/plugins/install'

import type { ReviewRequest } from './review-plugin'

export const INSTALL_PAGE = '/dashboard/plugins/install'
export const NEW_PLUGIN = '/dashboard/plugins/new'
export const editPage = (id: string) => `/dashboard/plugins/${id}/edit`
export const updatePage = (id: string) => `/dashboard/plugins/${id}/update`
export const pluginPage = (id: string) => `/dashboard/plugins?plugin=${id}`

/** Which editor code left for a review belongs to: a draft's, a plugin's, or a new one's. */
export const editorKey = (pluginId: string | null, draftId?: string) =>
  draftId ? `draft:${draftId}` : (pluginId ?? 'new')

export type Handoff =
  | { kind: 'review'; review: PluginReview; request: ReviewRequest }
  | { kind: 'source'; source: string; name?: string }

let pending: { to: string; handoff: Handoff } | null = null
const editing = new Map<string, { source: string; base: string | null }>()

/** Leaves `handoff` for the page at `to`. */
export function handOff(to: string, handoff: Handoff) {
  pending = { to, handoff }
}

/**
 * What was left for the page at `to`. Read it in a state initializer and
 * clear it in an effect, so a strict-mode second render still sees it.
 */
export function peekHandoff(to: string): Handoff | null {
  return pending?.to === to ? pending.handoff : null
}

export function clearHandoff(to: string) {
  if (pending?.to === to) pending = null
}

/**
 * The unsaved code in an editor (`new`, or a plugin's id), for Back from
 * its review, with the installed source it was based on.
 */
export function keepEditing(
  key: string,
  source: string | null,
  base: string | null = null
) {
  if (source === null) editing.delete(key)
  else editing.set(key, { source, base })
}

/** The code left in that editor, unless the plugin changed since. */
export function stillEditing(key: string, base: string | null) {
  const left = editing.get(key)
  return left && left.base === base ? left.source : null
}
