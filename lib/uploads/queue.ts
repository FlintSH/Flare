import {
  type UploadActivity,
  setUploadActivity,
  uploadActivity,
} from './activity'
import {
  type UploadOptions,
  type UploadResponse,
  partitionBySize,
  uploadFile,
} from './client'
import { createSpeedMeter } from './speed'

export { type UploadActivity, uploadActivity }

export type QueuedFile = {
  readonly key: number
  readonly file: File
  /** An object URL for images, revoked when the file leaves the queue. */
  readonly preview?: string
  /** Bytes sent in the current attempt. */
  readonly uploaded: number
  /** Whole percent of the file sent. */
  readonly progress: number
  /** Bytes per second while it is sent; null before it can be measured. */
  readonly speed: number | null
}

export type UploadBatch = {
  readonly uploaded: readonly UploadResponse[]
  /** Set when a file failed. It and the files after it were not sent. */
  readonly failure?: {
    /** The whole batch's outcome, for a notification. */
    readonly message: string
    /** Why the first remaining file failed. */
    readonly reason: string
    readonly remaining: readonly File[]
  }
}

let filesStarted = 0

const percent = (file: File, uploaded: number) =>
  file.size > 0 ? Math.min(100, Math.round((uploaded / file.size) * 100)) : 100

function batchFailure(sent: number, reason: string) {
  if (!sent) return reason
  const sentence = /[.!?]$/.test(reason) ? reason : `${reason}.`
  return `${sent} ${sent === 1 ? 'file uploaded' : 'files uploaded'}. ${sentence} Retry the remaining files.`
}

export function createUploadQueue(send = uploadFile) {
  let state: {
    readonly files: readonly QueuedFile[]
    readonly uploading: boolean
  } = { files: [], uploading: false }
  const watchers = new Set<() => void>()
  let keys = 0
  let disposed = false

  const update = (next: Partial<typeof state>) => {
    state = { ...state, ...next }
    if (disposed) return
    for (const watch of watchers) watch()
  }
  const revoke = (files: readonly QueuedFile[]) => {
    for (const { preview } of files) if (preview) URL.revokeObjectURL(preview)
  }
  const track = (
    key: number | undefined,
    uploaded: number,
    speed: number | null
  ) => {
    if (key === undefined) return
    update({
      files: state.files.map((item) =>
        item.key === key
          ? { ...item, uploaded, progress: percent(item.file, uploaded), speed }
          : item
      ),
    })
  }

  async function run(
    files: readonly File[],
    options: UploadOptions,
    queued?: readonly number[]
  ): Promise<UploadBatch | null> {
    if (disposed || state.uploading || !files.length) return null
    update({ uploading: true })
    const uploaded: UploadResponse[] = []
    const sent = new Set<number>()
    let failure: UploadBatch['failure']
    let id = 0
    let currentIndex = 0
    try {
      for (const [index, file] of files.entries()) {
        if (disposed) break
        const key = queued?.[index]
        if (key !== undefined && !state.files.some((item) => item.key === key))
          continue
        currentIndex = index
        const current = ++filesStarted
        id = current
        const measure = createSpeedMeter()
        const show = (bytes: number, speed: number | null) =>
          setUploadActivity({
            file: {
              id: current,
              name: file.name,
              size: file.size,
              uploaded: bytes,
              progress: bytes ? percent(file, bytes) : 0,
              speed,
            },
            uploading: true,
          })
        show(0, null)
        track(key, 0, measure(0))
        uploaded.push(
          // react-doctor-disable-next-line react-doctor/async-await-in-loop -- files upload one at a time, in the order chosen
          await send(file, options, (bytes) => {
            if (disposed) return
            const speed = measure(bytes)
            track(key, bytes, speed)
            // Another uploader on the page may have started a newer file.
            if (uploadActivity.get().file?.id === current) show(bytes, speed)
          })
        )
        if (key !== undefined) sent.add(key)
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Upload failed'
      const remaining = queued
        ? files.filter(
            (_, index) =>
              index >= currentIndex &&
              state.files.some((item) => item.key === queued[index])
          )
        : files.slice(currentIndex)
      failure = {
        message: batchFailure(uploaded.length, reason),
        reason,
        remaining,
      }
    }
    const latest = uploadActivity.get()
    if (latest.file?.id === id)
      setUploadActivity({ ...latest, uploading: false })
    revoke(state.files.filter((item) => sent.has(item.key)))
    update({
      uploading: false,
      files: state.files.filter((item) => !sent.has(item.key)),
    })
    return failure ? { uploaded, failure } : { uploaded }
  }

  return {
    getState: () => state,
    subscribe(watch: () => void) {
      watchers.add(watch)
      return () => {
        watchers.delete(watch)
      }
    },
    /** Queues the files within the server's maximum size; returns the rest. */
    add(files: readonly File[], maxSize: number | null) {
      if (disposed) return []
      const { fitting, tooLarge } = partitionBySize(files, maxSize)
      if (fitting.length)
        update({
          files: [
            ...state.files,
            ...fitting.map((file) => ({
              key: ++keys,
              file,
              preview: file.type.startsWith('image/')
                ? // react-doctor-disable-next-line react-doctor/no-create-object-url-without-revoke -- revoke() releases previews when files leave the queue
                  URL.createObjectURL(file)
                : undefined,
              uploaded: 0,
              progress: 0,
              speed: null,
            })),
          ],
        })
      return tooLarge
    },
    remove(key: number) {
      const removed = state.files.filter((item) => item.key === key)
      if (!removed.length) return
      revoke(removed)
      update({ files: state.files.filter((item) => item.key !== key) })
    },
    clear() {
      revoke(state.files)
      update({ files: [] })
    },
    /** Sent files leave the queue; the rest stay. */
    upload: (options: UploadOptions) =>
      run(
        state.files.map((item) => item.file),
        options,
        state.files.map((item) => item.key)
      ),
    /** Sends these files without queueing them, so nothing waits afterwards. */
    uploadFiles: (files: readonly File[], options: UploadOptions) =>
      run(files, options),
    /** Releases the previews when the queue's owner goes away. */
    dispose() {
      disposed = true
      const pending = state.files
      if (pending.length) {
        revoke(pending)
        state = { ...state, files: [] }
      }
      watchers.clear()
    },
  }
}
