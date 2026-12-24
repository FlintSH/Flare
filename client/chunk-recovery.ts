/**
 * Recovery for a tab that outlives an upgrade. The tab keeps the JavaScript
 * it loaded, and the first page it hasn't shown yet asks for a chunk the new
 * build no longer has. A reload brings the page in from the new build; a
 * record in session storage makes sure a chunk that also fails after that
 * reload shows the error instead of reloading again.
 */

const RELOAD_RECORD_KEY = 'flare.chunk-reload'
/** A failure this soon after a reload of the same address isn't an old tab. */
const RELOAD_RESULT_WINDOW_MS = 60_000

// How browsers and Vite's preload helper word a chunk that could not load.
const CHUNK_ERROR_MESSAGES = [
  'Failed to fetch dynamically imported module', // Chromium
  'error loading dynamically imported module', // Firefox
  'Importing a module script failed', // Safari
  'Unable to preload CSS', // Vite's stylesheet preload
]

function currentPath(): string {
  return `${window.location.pathname}${window.location.search}`
}

function reloadedRecently(): boolean {
  try {
    const record = JSON.parse(
      window.sessionStorage.getItem(RELOAD_RECORD_KEY) ?? 'null'
    ) as { path: string; at: number } | null
    return (
      record?.path === currentPath() &&
      Date.now() - record.at < RELOAD_RESULT_WINDOW_MS
    )
  } catch {
    return false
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

/** Whether `error` means a script or stylesheet chunk could not be loaded. */
export function isChunkLoadError(error: unknown): boolean {
  return (
    error instanceof Error &&
    CHUNK_ERROR_MESSAGES.some((text) => error.message.includes(text))
  )
}

/** Load the current address again from the server, with the build it runs now. */
export function reloadPage(): void {
  writeRecord()
  window.location.reload()
}

/**
 * After a chunk failed to load, reload once to pick up the new build. Does
 * nothing when this address was just reloaded, or when the record can't be
 * kept (a reload then could repeat without end).
 */
export function reloadAfterChunkError(): void {
  if (reloadedRecently() || !writeRecord()) return
  window.location.reload()
}
