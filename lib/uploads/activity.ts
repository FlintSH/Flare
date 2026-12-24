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
