/**
 * One file extracted from a drag-and-drop operation or `<input webkitdirectory>`
 * selection, together with its relative folder path when it came from a folder.
 */
export interface DroppedUploadItem {
  readonly file: File
  /** Forward-slash relative path such as `Photos/2026/shot.jpg`, or null for flat files. */
  readonly relativePath: string | null
}

/**
 * Synchronous snapshot captured inside the `drop` event handler before the
 * browser clears `dataTransfer.items`.
 */
export interface DropSnapshot {
  readonly entries: readonly FileSystemEntry[]
  readonly files: readonly File[]
}

export interface ReadDropResult {
  readonly items: readonly DroppedUploadItem[]
  readonly unreadable: number
  readonly hadFolders: boolean
}

type WebkitDataTransferItem = DataTransferItem & {
  webkitGetAsEntry?: () => FileSystemEntry | null
}

function normalizeRelativePath(raw: string | null | undefined): string | null {
  if (!raw) return null
  const trimmed = raw.replace(/^\/+/, '').replace(/\\/g, '/')
  return trimmed.includes('/') ? trimmed : null
}

/**
 * Must be called synchronously inside the `drop` event handler: browsers clear
 * `DataTransferItemList` as soon as the handler yields.
 */
export function captureDropSnapshot(
  dataTransfer: DataTransfer | null | undefined
): DropSnapshot {
  if (!dataTransfer) return { entries: [], files: [] }
  const entries: FileSystemEntry[] = []
  if (dataTransfer.items) {
    for (let i = 0; i < dataTransfer.items.length; i++) {
      const item = dataTransfer.items[i] as WebkitDataTransferItem | undefined
      if (!item || item.kind !== 'file') continue
      const entry =
        typeof item.webkitGetAsEntry === 'function'
          ? item.webkitGetAsEntry()
          : null
      if (entry) entries.push(entry)
    }
  }
  const files = Array.from(dataTransfer.files ?? [])
  return { entries, files }
}

function readAllDirectoryEntries(
  reader: FileSystemDirectoryReader
): Promise<FileSystemEntry[]> {
  return new Promise((resolve, reject) => {
    const all: FileSystemEntry[] = []
    // Chromium's FileSystemDirectoryReader returns at most 100 entries per
    // readEntries() call, so we must loop until it yields an empty batch.
    const next = () => {
      reader.readEntries(
        (batch) => {
          if (!batch.length) {
            resolve(all)
            return
          }
          all.push(...batch)
          next()
        },
        (error) => reject(error)
      )
    }
    next()
  })
}

function readFileEntry(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => {
    entry.file(resolve, reject)
  })
}

const yieldToMain = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

const DIRECTORY_CONCURRENCY = 8
const YIELD_EVERY = 200

/**
 * Recursively traverses a captured {@link DropSnapshot}, reading nested folders
 * of arbitrary depth and file count without truncating at 100 entries or
 * blocking the main thread.
 */
export async function readDropSnapshot(
  snapshot: DropSnapshot,
  {
    signal,
    onProgress,
  }: {
    signal?: AbortSignal
    onProgress?: (found: number) => void
  } = {}
): Promise<ReadDropResult> {
  if (!snapshot.entries.length) {
    const items = itemsFromFileList(snapshot.files)
    const hadFolders = items.some((item) => item.relativePath !== null)
    return { items, unreadable: 0, hadFolders }
  }

  const items: DroppedUploadItem[] = []
  let unreadable = 0
  let hadFolders = false
  let sinceYield = 0

  type QueueEntry = { entry: FileSystemEntry; prefix: string }
  const queue: QueueEntry[] = snapshot.entries.map((entry) => ({
    entry,
    prefix: '',
  }))
  let cursor = 0

  const reportProgress = () => {
    onProgress?.(items.length)
  }

  async function processOne(task: QueueEntry) {
    if (signal?.aborted) return
    const { entry, prefix } = task
    const path = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory) {
      hadFolders = true
      try {
        const reader = (entry as FileSystemDirectoryEntry).createReader()
        const children = await readAllDirectoryEntries(reader)
        for (const child of children) {
          queue.push({ entry: child, prefix: path })
        }
      } catch {
        unreadable += 1
      }
      return
    }
    if (entry.isFile) {
      try {
        const file = await readFileEntry(entry as FileSystemFileEntry)
        items.push({
          file,
          relativePath: prefix
            ? path
            : normalizeRelativePath(file.webkitRelativePath),
        })
        sinceYield += 1
        if (sinceYield >= YIELD_EVERY) {
          sinceYield = 0
          reportProgress()
          await yieldToMain()
        }
      } catch {
        unreadable += 1
      }
    }
  }

  while (cursor < queue.length && !signal?.aborted) {
    const batch: QueueEntry[] = []
    while (batch.length < DIRECTORY_CONCURRENCY && cursor < queue.length) {
      batch.push(queue[cursor++]!)
    }
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- drains a growing BFS directory queue in bounded parallel waves
    await Promise.all(batch.map(processOne))
  }

  reportProgress()
  return { items, unreadable, hadFolders }
}

/**
 * Reads drops side by side, so a second folder never costs the files of the
 * first. `show` gets how many files the scans still running have found, once
 * one takes long enough to mention, and null when none is left.
 */
export function createDropScans(
  show: (scan: { found: number } | null) => void
) {
  let controller = new AbortController()
  const running = new Map<DropSnapshot, number>()
  const update = () =>
    show(
      running.size
        ? { found: [...running.values()].reduce((sum, count) => sum + count) }
        : null
    )
  return {
    /** What was dropped, or null when it was cancelled. */
    async read(snapshot: DropSnapshot): Promise<ReadDropResult | null> {
      const { signal } = controller
      const count = (found: number) => {
        if (signal.aborted) return
        running.set(snapshot, found)
        update()
      }
      const reveal = setTimeout(() => count(0), 150)
      try {
        const result = await readDropSnapshot(snapshot, {
          signal,
          onProgress: (found) => {
            if (running.has(snapshot)) count(found)
          },
        })
        return signal.aborted ? null : result
      } finally {
        clearTimeout(reveal)
        if (running.delete(snapshot)) update()
      }
    },
    cancel() {
      controller.abort()
      controller = new AbortController()
      running.clear()
      update()
    },
  }
}

/** Normalizes a FileList or File[] (including `<input webkitdirectory>`). */
export function itemsFromFileList(
  files: FileList | readonly File[]
): DroppedUploadItem[] {
  const list = Array.from(files)
  return list.map((file) => ({
    file,
    relativePath: normalizeRelativePath(
      (file as File & { webkitRelativePath?: string }).webkitRelativePath
    ),
  }))
}

/**
 * Folder segments for a file's relative path, or empty when the file is flat.
 * Example: `'Photos/2026/shot.jpg'` -> `['Photos', '2026']`.
 */
export function folderSegmentsOf(
  relativePath: string | null | undefined
): string[] {
  if (!relativePath) return []
  const parts = relativePath.split('/').filter(Boolean)
  if (parts.length <= 1) return []
  return parts.slice(0, -1)
}

/** Deduplicated folder paths present in `items`, sorted shallowest first. */
export function uniqueFolderPaths(
  items: readonly { readonly relativePath?: string | null }[]
): string[][] {
  const byKey = new Map<string, string[]>()
  for (const item of items) {
    const segments = folderSegmentsOf(item.relativePath)
    if (!segments.length) continue
    const key = segments.join('/')
    if (!byKey.has(key)) byKey.set(key, segments)
  }
  return [...byKey.values()].sort(
    (a, b) => a.length - b.length || a.join('/').localeCompare(b.join('/'))
  )
}
