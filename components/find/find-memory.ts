import type { KeyboardEvent } from 'react'

/**
 * What Find remembers between openings, kept apart from the hook so the row
 * builders and the palette can share it.
 */

/** A button inside the list keeps Enter and Space, which the field would take. */
export const ownKeys = (event: KeyboardEvent<HTMLButtonElement>) => {
  if (event.key === 'Enter' || event.key === ' ') event.stopPropagation()
}

/** The search a result was last opened from, for the next opening. */
type LastFind = {
  query: string
  row: string
  at: number
  /** Whose: another account signed in in this tab doesn't get it. */
  user: string | undefined
}
let lastFind: LastFind | null = null
/** Remembers the search a result is opened from. */
export function rememberFind(find: LastFind) {
  lastFind = find
}
/** How long it's remembered: long enough to look at the next match. */
const RESUME_MS = 5 * 60_000

/** The search to open with again, once, if it's this account's and recent. */
export function takeLastFind(user: string | undefined) {
  const last = lastFind
  lastFind = null
  return last && last.user === user && Date.now() - last.at < RESUME_MS
    ? last
    : null
}
/** Reads it without taking it (React may run an initializer twice). */
export function peekLastFind(user: string | undefined) {
  const last = lastFind
  return last && last.user === user && Date.now() - last.at < RESUME_MS
    ? last
    : null
}
