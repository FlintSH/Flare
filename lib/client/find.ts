/**
 * Asking for search from anywhere on a dashboard page: the account menu and
 * the phone's navigation open the same overlay ⌘K does. Browser-safe.
 */
const FIND = 'flare:find'

export function openFind() {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new Event(FIND))
}

export function onOpenFind(open: () => void) {
  if (typeof window === 'undefined') return () => {}
  window.addEventListener(FIND, open)
  return () => window.removeEventListener(FIND, open)
}

/** ⌘K on Apple keyboards, Ctrl K elsewhere. */
export function findShortcut() {
  return typeof navigator !== 'undefined' &&
    /Mac|iPhone|iPad/.test(navigator.userAgent)
    ? '⌘K'
    : 'Ctrl K'
}
