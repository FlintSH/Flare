import { availableParallelism } from 'node:os'
import type { Readable } from 'node:stream'

import {
  MAX_SAVED_WIDTH,
  saveThumbnail,
  savedThumbnail,
} from '@/lib/files/saved-thumbnails'
import { readBoundedStream } from '@/lib/files/stream-guard'
import { THUMBNAIL_WIDTHS } from '@/lib/files/urls'
import { loggers } from '@/lib/logger'
import { childScriptPath } from '@/lib/runtime/child-scripts'
import { AnsweredError, modelProcess } from '@/lib/runtime/model-process'
import { getStorageProvider } from '@/lib/storage'
import { untilAborted } from '@/lib/storage/unanswered'

const logger = loggers.files

/** Larger originals are sent as they are rather than read into memory. */
const MAX_SOURCE_BYTES = 32 * 1024 ** 2
/** A decoded image past this many pixels is refused before it is decoded. */
const MAX_SOURCE_PIXELS = 100_000_000
/** How long reading an original may take, and again how long resizing it may. */
const MAX_SECONDS = 20
/**
 * Resizes that may wait for a slot. Past this the answer is the original at
 * once, so a flood of requests can't queue without end.
 */
const MAX_WAITING = 256
// The stored type is the uploader's claim, so the bytes' own signature
// decides. Nothing else reaches the image library: SVG is never rasterized
// here, and a GIF would lose its animation, so both are sent as they are.
const RESIZABLE = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
])
/** Resized copies kept in memory, in bytes. */
const CACHE_BYTES = 64 * 1024 ** 2
/** What an entry with no bytes counts as, so they are evicted too. */
const EMPTY_COST = 1024

type Thumbnail = Buffer | null
/** The requests waiting for one copy. One without a signal never gives up. */
type Requesters = {
  signals: (AbortSignal | undefined)[]
  cancelled: boolean
  /** While this copy is queued, its last reader can give up its place. */
  leave?: () => void
}

type ThumbnailState = {
  /** Least recently used first. Null marks an image that can't be resized. */
  cached: Map<string, Thumbnail>
  bytes: number
  making: Map<string, { thumbnail: Promise<Thumbnail>; requesters: Requesters }>
  running: number
  waiting: (() => void)[]
}

const state: ThumbnailState = {
  cached: new Map(),
  bytes: 0,
  making: new Map(),
  running: 0,
  waiting: [],
}
/** For tests. */
export { state as thumbnailState }

const resizer = modelProcess({
  name: 'Thumbnail worker',
  script: () => childScriptPath('lib/files/thumbnail-worker.mjs'),
  args: () => [],
  // Fewer malloc arenas keep the image library's memory low.
  env: { MALLOC_ARENA_MAX: '2' },
  idleMs: 15_000,
  // The worker itself gives up on an image after MAX_SECONDS. One that hasn't
  // answered five seconds later is stuck.
  requestMs: (MAX_SECONDS + 5) * 1000,
  logger,
})

/**
 * The image library, loaded on first use: a platform without its binary still
 * serves originals. Its operation cache is off. Every image here arrives as a
 * new buffer, so the cache never answered a request, and it held 50 MB once a
 * library of video frames was shown.
 */
export async function loadSharp() {
  const { default: sharp } = await import('sharp')
  sharp.cache(false)
  return sharp
}

/**
 * The thumbnail width a `w` query value asks for; null when the value isn't
 * a positive whole number.
 */
export function thumbnailWidth(value: string): number | null {
  if (!/^[1-9]\d{0,5}$/.test(value)) return null
  const requested = Number(value)
  return (
    THUMBNAIL_WIDTHS.find((width) => width >= requested) ??
    THUMBNAIL_WIDTHS[THUMBNAIL_WIDTHS.length - 1]
  )
}

/**
 * Starts the resize worker for an image that is about to be shown, because
 * its start takes longer than most resizes.
 */
export function expectThumbnail(mimeType: string) {
  if (RESIZABLE.has(mimeType)) resizer.prepare()
}

const cost = (thumbnail: Thumbnail) => thumbnail?.length ?? EMPTY_COST

function remember(key: string, thumbnail: Thumbnail) {
  state.cached.set(key, thumbnail)
  state.bytes += cost(thumbnail)
  for (const [oldest, bytes] of state.cached) {
    if (state.bytes <= CACHE_BYTES) break
    state.cached.delete(oldest)
    state.bytes -= cost(bytes)
  }
}

function cancelIfAbandoned(requesters: Requesters) {
  if (!requesters.signals.every((signal) => signal?.aborted)) return false
  // A new reader must not join work that already decided to skip this copy.
  requesters.cancelled = true
  return true
}

/** Give back the queue place as soon as the last reader leaves. */
function waitForSlot(requesters: Requesters) {
  return new Promise<boolean>((resolve) => {
    const finish = (started: boolean) => {
      for (const signal of requesters.signals)
        signal?.removeEventListener('abort', leave)
      requesters.leave = undefined
      resolve(started)
    }
    const start = () => finish(true)
    const leave = () => {
      const index = state.waiting.indexOf(start)
      if (index < 0 || !cancelIfAbandoned(requesters)) return
      state.waiting.splice(index, 1)
      finish(false)
    }
    state.waiting.push(start)
    requesters.leave = leave
    for (const signal of requesters.signals)
      signal?.addEventListener('abort', leave)
  })
}

/**
 * Decoding is CPU work. Leave a core free, so a screen of new thumbnails
 * doesn't stall the server.
 * A slot is held from reading the original to the finished copy, which also
 * bounds how many originals are in memory at once. Null when too many
 * resizes already wait.
 */
async function withResizeSlot<T>(
  requesters: Requesters,
  run: () => Promise<T>
): Promise<T | null> {
  const slots = Math.max(1, Math.min(3, availableParallelism() - 1))
  if (state.running >= slots) {
    if (state.waiting.length >= MAX_WAITING || cancelIfAbandoned(requesters))
      return null
    if (!(await waitForSlot(requesters))) return null
  } else state.running++
  try {
    return await run()
  } finally {
    // A waiting resize takes this slot over; otherwise it is free again.
    const next = state.waiting.shift()
    if (next) next()
    else state.running--
  }
}

/** The stream's bytes; null past the size limit. Rejects at the deadline. */
async function read(
  stream: Readable,
  deadline: AbortSignal
): Promise<Buffer | null> {
  return readBoundedStream(stream, {
    idleMs: MAX_SECONDS * 1000,
    maxBytes: MAX_SOURCE_BYTES,
    signal: deadline,
  })
}

async function resize(source: Buffer, width: number): Promise<Thumbnail> {
  const { fileTypeFromBuffer } = await import('file-type')
  // Bytes whose type can't be read are no image either.
  const type = await fileTypeFromBuffer(source).catch(() => undefined)
  if (!type || !RESIZABLE.has(type.mime)) return null
  return resizeInWorker(source, width)
}

/** `source` is the image's bytes, or the path of a file with a checked type. */
function resizeInWorker(source: Buffer | string, width: number) {
  return resizer.request<Thumbnail>({
    source,
    width,
    maxPixels: MAX_SOURCE_PIXELS,
    timeoutSeconds: MAX_SECONDS,
  })
}

/**
 * Where a copy is made from: the stored file, unless a source is given. A
 * string is a path the worker opens itself.
 */
type Source = (file: {
  id: string
  path: string
}) => Promise<Buffer | string | null>

/**
 * On local storage the worker reads the file, so its bytes never pass through
 * the server. Rejects when storage can't give the file now.
 */
async function stored(file: { id: string; path: string }) {
  const storage = await getStorageProvider()
  const path = storage.localPath?.(file.path)
  // The image library takes "name[options]" as options for the file "name".
  if (!path || path.includes('[')) return storedBytes(file)
  const deadline = AbortSignal.timeout(MAX_SECONDS * 1000)
  const size = await storage.getFileSize(file.path, deadline)
  if (size > MAX_SOURCE_BYTES) return null
  const { fileTypeFromFile } = await import('file-type')
  const type = await untilAborted(fileTypeFromFile(path), deadline)
  return type && RESIZABLE.has(type.mime) ? path : null
}

async function storedBytes(file: { id: string; path: string }) {
  const deadline = AbortSignal.timeout(MAX_SECONDS * 1000)
  const storage = await getStorageProvider()
  return read(
    await storage.getFileStream(file.path, undefined, deadline),
    deadline
  )
}

async function make(
  key: string,
  file: { id: string; path: string },
  width: number,
  requesters: Requesters,
  load: Source
): Promise<Thumbnail> {
  // Every browser that asked has since given up, as when cards scroll out of
  // view while their previews wait. Don't make what nobody will see.
  if (cancelIfAbandoned(requesters)) return null
  const reason = (error: unknown) => ({ fileId: file.id, error })
  let source: Buffer | string | null
  try {
    source = await load(file)
  } catch (error) {
    // Storage may answer next time, so this isn't remembered. The original's
    // own route reports what is wrong.
    logger.debug('Thumbnail source could not be read', reason(error))
    return null
  }
  if (cancelIfAbandoned(requesters)) return null
  let thumbnail: Thumbnail = null
  if (source) {
    try {
      thumbnail =
        typeof source === 'string'
          ? await resizeInWorker(source, width)
          : await resize(source, width)
    } catch (error) {
      // To the worker a disk that fails or stalls looks like a broken image.
      // Reading the bytes here tells them apart.
      if (typeof source === 'string' && error instanceof AnsweredError)
        return make(key, file, width, requesters, storedBytes)
      logger.debug('Thumbnail could not be resized', reason(error))
      // Every image the worker had when it went away lands here, not only
      // the one that may have caused it, so none of them is remembered.
      if (!(error instanceof AnsweredError)) return null
    }
  }
  remember(key, thumbnail)
  return thumbnail
}

/**
 * A WebP copy of a stored image no wider than `width`, or null when the
 * original should be sent instead: it isn't a still JPEG, PNG, WebP or AVIF,
 * it is too large to resize, it couldn't be read or decoded in time, too
 * many resizes are waiting, or the resize worker went away while it had the
 * image. Copies are kept in memory up to `CACHE_BYTES`, and so are the answers
 * that an image can't be resized. The last two reasons aren't kept: the next
 * request tries again. Copies up to `MAX_SAVED_WIDTH` are also saved with
 * their file, so they are made once.
 *
 * `signal` is the request's: a copy every requester stopped waiting for is
 * not made, and they get null. The caller has already checked that the
 * requester may read the file, and checks again for every request, so a copy
 * of a file that was deleted or made private is never sent on its own: it
 * stays unreachable here until newer copies push it out. A file's bytes never
 * change under its ID and path, so they name its copies.
 */
export async function resizedThumbnail(
  file: { id: string; path: string; size: number },
  width: number,
  signal?: AbortSignal,
  /** For a file that isn't itself the picture, such as a video's frame. */
  source?: Source
): Promise<Thumbnail> {
  const key = `${file.id}:${file.path}:${width}`
  if (state.cached.has(key)) {
    const cached = state.cached.get(key)!
    // Move it to the recently used end.
    state.cached.delete(key)
    state.cached.set(key, cached)
    return cached
  }
  // `size` is in megabytes.
  if (!source && file.size * 1024 ** 2 > MAX_SOURCE_BYTES) return null
  // Requests for the same copy while it is being made share the work.
  const making = state.making.get(key)
  if (making && !making.requesters.cancelled) {
    making.requesters.signals.push(signal)
    if (making.requesters.leave)
      signal?.addEventListener('abort', making.requesters.leave)
    return making.thumbnail
  }
  const requesters: Requesters = { signals: [signal], cancelled: false }
  // A video's frame is saved already.
  const saves = !source && width <= MAX_SAVED_WIDTH
  const thumbnail = (async () => {
    const saved = saves && (await savedThumbnail(file, width))
    if (saved) {
      remember(key, saved)
      return saved
    }
    const made = await withResizeSlot(requesters, () =>
      make(key, file, width, requesters, source ?? stored)
    )
    if (saves && made) void saveThumbnail(file, width, made)
    return made
  })().finally(() => {
    // A cancelled copy may already have a replacement.
    if (state.making.get(key)?.requesters === requesters)
      state.making.delete(key)
  })
  state.making.set(key, { thumbnail, requesters })
  return thumbnail
}
