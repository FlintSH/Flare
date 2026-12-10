/**
 * What the uploads on this page are doing, for the one progress display. It
 * is kept apart from the upload queue so that display, which every page
 * carries, doesn't bring the uploader with it.
 */
export type UploadActivity = {
  /** The file being sent, or a batch summary when multiple files are transferring. */
  readonly file: {
    readonly id: number
    readonly name: string
    readonly size: number
    /** Bytes sent so far. */
    readonly uploaded: number
    readonly progress: number
    /** Bytes per second; null before it can be measured. */
    readonly speed: number | null
  } | null
  readonly uploading: boolean
  /** True when the tray is paused by the user or offline while files wait. */
  readonly paused?: boolean
  /** Batch counts when uploading multiple files together. */
  readonly batch?: {
    readonly done: number
    readonly total: number
    readonly active: number
    readonly failed: number
  }
}

let activity: UploadActivity = { file: null, uploading: false }
const watchers = new Set<() => void>()

export const uploadActivity = {
  get: (): UploadActivity => activity,
  subscribe(watch: () => void) {
    watchers.add(watch)
    return () => {
      watchers.delete(watch)
    }
  },
}

/** For the upload queue, which is what reports activity. */
export function setUploadActivity(next: UploadActivity) {
  activity = next
  for (const watch of watchers) watch()
}

/** Controls registered by the active tray so the global progress toast stays light. */
export type UploadActivityControls = {
  readonly pause: () => void
  readonly resume: () => void
}

let controls: UploadActivityControls | null = null

export function setUploadActivityControls(next: UploadActivityControls | null) {
  controls = next
}

export function getUploadActivityControls(): UploadActivityControls | null {
  return controls
}

/**
 * Active recursive folder scan triggered by a global drop outside the Upload
 * page, so the corner UI can show scan progress and a Cancel button.
 */
export type FolderScanActivity = {
  readonly found: number
  readonly cancel: () => void
} | null

let folderScan: FolderScanActivity = null
const scanWatchers = new Set<() => void>()

export const folderScanActivity = {
  get: (): FolderScanActivity => folderScan,
  subscribe(watch: () => void) {
    scanWatchers.add(watch)
    return () => {
      scanWatchers.delete(watch)
    }
  },
}

export function setFolderScanActivity(next: FolderScanActivity) {
  folderScan = next
  for (const watch of scanWatchers) watch()
}

let dockMounted = false
const dockWatchers = new Set<() => void>()

export const uploadDockState = {
  isMounted: () => dockMounted,
  subscribe(watch: () => void) {
    dockWatchers.add(watch)
    return () => {
      dockWatchers.delete(watch)
    }
  },
}

/** Called by UploadDock while mounted outside `/dashboard/upload` so toast fallbacks avoid duplicates. */
export function setUploadDockMounted(mounted: boolean) {
  if (dockMounted === mounted) return
  dockMounted = mounted
  for (const watch of dockWatchers) watch()
}

/**
 * Where the Upload page's file numbers start, apart from the drop zone's, so
 * the progress card never mistakes one uploader's file for the other's.
 */
export const TRAY_ACTIVITY = 1_000_000

/** Whether the progress card's file is the Upload page's, which shows its own. */
export const isTrayActivity = (id: number) => id > TRAY_ACTIVITY
