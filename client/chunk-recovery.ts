/**
 * Recovery for a tab that outlives an upgrade. The tab keeps the JavaScript
 * it loaded, and the first page it hasn't shown yet asks for a chunk the new
 * build no longer has. Like a full navigation, a reload brings the page in from
 * the new build; a reload record in session storage makes sure a chunk that
 * also fails after that reload shows the error instead of reloading again.
 */

const RELOAD_RECORD_KEY = 'flare.chunk-reload'
/**
 * A document whose navigation began this soon after a recorded reload is that
 * reload's result. The window includes time spent on a "Leave site?" prompt.
 */
const RELOAD_RESULT_WINDOW_MS = 60_000
/** Slack for the clock behind `performance.timeOrigin` against `Date.now()`. */
const CLOCK_SLACK_MS = 1_000

// How browsers and Vite's preload helper word a chunk that could not load.
// Vite also reports every failed dynamic import with `vite:preloadError`;
// these cover imports it did not wrap, such as in development.
const CHUNK_ERROR_MESSAGES = [
  'Failed to fetch dynamically imported module', // Chromium
  'error loading dynamically imported module', // Firefox
  'Importing a module script failed', // Safari
  'Unable to preload CSS', // Vite's stylesheet preload
]

const reportedChunkErrors = new WeakSet<object>()

interface ReloadRecord {
  path: string
  at: number
}

function currentPath(): string {
  return `${window.location.pathname}${window.location.search}`
}

function readRecord(): ReloadRecord | null {
  try {
    const raw = window.sessionStorage.getItem(RELOAD_RECORD_KEY)
    if (!raw) return null
    const record = JSON.parse(raw) as Partial<ReloadRecord>
    return typeof record.path === 'string' && typeof record.at === 'number'
      ? { path: record.path, at: record.at }
      : null
  } catch {
    return null
  }
}

function writeRecord(): boolean {
  try {
    window.sessionStorage.setItem(
      RELOAD_RECORD_KEY,
      JSON.stringify({ path: currentPath(), at: Date.now() })
    )
    return true
  } catch {
    return false
  }
}

/** Remember `error` as a chunk that failed to load (from `vite:preloadError`). */
export function markChunkLoadError(error: unknown): void {
  if (typeof error === 'object' && error !== null) {
    reportedChunkErrors.add(error)
  }
}

/** Whether `error` means a script or stylesheet chunk could not be loaded. */
export function isChunkLoadError(error: unknown): boolean {
  if (typeof error === 'object' && error !== null) {
    if (reportedChunkErrors.has(error)) return true
  }
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : ''
  return CHUNK_ERROR_MESSAGES.some((text) => message.includes(text))
}

/**
 * Whether this document is the reload that a chunk failure on this same
 * address asked for, so a second failure means the chunk itself is broken.
 */
export function cameFromChunkReload(): boolean {
  if (typeof window === 'undefined') return false
  const record = readRecord()
  if (!record || record.path !== currentPath()) return false
  const origin =
    typeof performance !== 'undefined' && performance.timeOrigin
      ? performance.timeOrigin
      : null
  if (origin === null) {
    return Date.now() - record.at < RELOAD_RESULT_WINDOW_MS
  }
  return (
    record.at <= origin + CLOCK_SLACK_MS &&
    origin - record.at < RELOAD_RESULT_WINDOW_MS
  )
}

/**
 * Load the current address again from the server, which brings in the build
 * it runs now. Records the reload so the next document can tell.
 */
export function reloadPage(): void {
  if (typeof window === 'undefined') return
  writeRecord()
  window.location.reload()
}

/**
 * After a chunk failed to load, reload once to pick up the new build. Returns
 * false, and does nothing, when this document already is that reload or the
 * record can't be kept (a reload then could repeat without end).
 */
export function reloadAfterChunkError(): boolean {
  if (typeof window === 'undefined' || cameFromChunkReload()) return false
  if (!writeRecord()) return false
  window.location.reload()
  return true
}

/** Listen for Vite's report of a dynamic import that failed. */
export function installChunkRecovery(target: Window = window): () => void {
  const onPreloadError = (event: Event) => {
    markChunkLoadError((event as Event & { payload?: unknown }).payload)
  }
  target.addEventListener('vite:preloadError', onPreloadError)
  return () => target.removeEventListener('vite:preloadError', onPreloadError)
}
