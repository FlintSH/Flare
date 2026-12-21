import { fileTypeFromBuffer } from 'file-type'
import { type ChildProcess, fork } from 'node:child_process'
import { existsSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import type { Readable } from 'node:stream'

import { readBoundedStream } from '@/lib/files/stream-guard'
import { loggers } from '@/lib/logger'
import { getStorageProvider } from '@/lib/storage'

const logger = loggers.files

/**
 * The widths thumbnails are made in. A request gets the first one that is at
 * least as wide as it asked for, so the widths a browser can choose from
 * share a few resized copies.
 */
export const THUMBNAIL_WIDTHS = [256, 384, 640, 828, 1080, 1920] as const

/** Larger originals are sent as they are rather than read into memory. */
const MAX_SOURCE_BYTES = 32 * 1024 ** 2
/** A decoded image past this many pixels is refused before it is decoded. */
const MAX_SOURCE_PIXELS = 100_000_000
/** How long reading an original may take, and again how long resizing it may. */
const MAX_SECONDS = 20
/** How long an idle thumbnail worker stays alive before exiting to free RSS. */
const WORKER_IDLE_MS = 15_000
/** How long a forked thumbnail worker has to send its ready handshake. */
const WORKER_STARTUP_MS = 10_000
/**
 * How much longer than an image's resize limit its worker has to answer
 * before it counts as stuck. The worker reports an image that ran out of time
 * itself, so one slow image doesn't cost the other images their resizes.
 */
const WORKER_GRACE_MS = 5_000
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
type Requesters = (AbortSignal | undefined)[]

type ThumbnailState = {
  /** Least recently used first. Null marks an image that can't be resized. */
  cached: Map<string, Thumbnail>
  bytes: number
  making: Map<string, { thumbnail: Promise<Thumbnail>; requesters: Requesters }>
  running: number
  waiting: (() => void)[]
}

type WorkerAnswer = {
  ready?: boolean
  id?: number
  result?: Buffer | Uint8Array | null
  error?: string
}

type PendingResize = {
  child: ChildProcess
  resolve: (result: Thumbnail) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
  cleanupAbort?: () => void
}

type WorkerState = {
  child: ChildProcess | null
  ready: Promise<ChildProcess> | null
  pending: Map<number, PendingResize>
  nextId: number
  idle: ReturnType<typeof setTimeout> | null
  /** Test overrides; unset in production. */
  scriptPath?: string
  idleMs?: number
  requestMs?: number
  graceMs?: number
  startupMs?: number
}

// Route bundles each load their own copy of this module; they share one cache
// and one forked resize worker.
const stateKey = Symbol.for('flare.files.thumbnails')
const workerStateKey = Symbol.for('flare.files.thumbnailWorker')
const processState = globalThis as typeof globalThis & {
  [stateKey]?: ThumbnailState
  [workerStateKey]?: WorkerState
}
const state: ThumbnailState = (processState[stateKey] ??= {
  cached: new Map(),
  bytes: 0,
  making: new Map(),
  running: 0,
  waiting: [],
})
const workerState: WorkerState = (processState[workerStateKey] ??= {
  child: null,
  ready: null,
  pending: new Map(),
  nextId: 1,
  idle: null,
})

class WorkerUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WorkerUnavailableError'
  }
}

/**
 * The worker exited, stopped answering or couldn't be sent the job. That says
 * nothing about the image, so it isn't remembered as one that can't be
 * resized, and its next request tries again.
 */
class WorkerLostError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WorkerLostError'
  }
}

const defaultWorkerPath = () =>
  join(
    /* turbopackIgnore: true */ process.cwd(),
    'lib',
    'files',
    'thumbnail-worker.mjs'
  )

/**
 * Use the isolated worker process by default in development and production,
 * while staying in-process under test runners (unless explicitly opted in with
 * `FLARE_THUMBNAIL_IN_PROCESS=0`) or when `FLARE_THUMBNAIL_IN_PROCESS=1`.
 */
function shouldUseWorker(): boolean {
  if (process.env.FLARE_THUMBNAIL_IN_PROCESS === '1') return false
  if (process.env.FLARE_THUMBNAIL_IN_PROCESS === '0') return true
  if (process.env.NODE_ENV === 'test' || Boolean(process.env['VITEST'])) {
    return false
  }
  return true
}

function unrefWorker(child: ChildProcess) {
  child.unref()
  const channel = child.channel as { unref?: () => void } | undefined
  channel?.unref?.()
  const stderr = child.stderr as { unref?: () => void } | null
  stderr?.unref?.()
}

function refWorker(child: ChildProcess) {
  child.ref()
  const channel = child.channel as { ref?: () => void } | undefined
  channel?.ref?.()
}

function clearIdleTimer() {
  if (workerState.idle) {
    clearTimeout(workerState.idle)
    workerState.idle = null
  }
}

function stopWorker(
  child: ChildProcess | null = workerState.child,
  signal: NodeJS.Signals = 'SIGTERM'
) {
  if (!child) return
  if (workerState.child === child) {
    clearIdleTimer()
    workerState.child = null
    workerState.ready = null
  }
  try {
    child.kill(signal)
  } catch {
    // Already exited.
  }
}

function scheduleIdleStop() {
  clearIdleTimer()
  if (!workerState.child || workerState.pending.size > 0) return
  unrefWorker(workerState.child)
  const idleMs = workerState.idleMs ?? WORKER_IDLE_MS
  workerState.idle = setTimeout(() => {
    workerState.idle = null
    if (workerState.pending.size === 0 && workerState.child) {
      stopWorker(workerState.child, 'SIGTERM')
    } else {
      scheduleIdleStop()
    }
  }, idleMs)
  workerState.idle.unref()
}

function failAllForChild(child: ChildProcess, error: Error) {
  for (const [id, pending] of workerState.pending) {
    if (pending.child !== child) continue
    clearTimeout(pending.timer)
    pending.cleanupAbort?.()
    workerState.pending.delete(id)
    pending.reject(error)
  }
}

function startWorker(): Promise<ChildProcess> {
  clearIdleTimer()
  if (
    workerState.child &&
    workerState.child.connected &&
    workerState.child.exitCode === null &&
    workerState.child.signalCode === null
  ) {
    return Promise.resolve(workerState.child)
  }
  if (workerState.ready) return workerState.ready

  const scriptPath = workerState.scriptPath ?? defaultWorkerPath()
  if (!existsSync(scriptPath)) {
    return Promise.reject(
      new WorkerUnavailableError(
        `Thumbnail worker script not found at ${scriptPath}`
      )
    )
  }

  const startupMs = workerState.startupMs ?? WORKER_STARTUP_MS
  const workerExecArgv =
    typeof process.versions?.node === 'string' &&
    !('bun' in process.versions) &&
    !('deno' in process.versions)
      ? ['--max-old-space-size=192']
      : []
  const ready = new Promise<ChildProcess>((resolve, reject) => {
    let child: ChildProcess
    try {
      child = fork(scriptPath, [], {
        // Image buffers travel as binary typed arrays, not JSON number lists.
        serialization: 'advanced',
        execArgv: workerExecArgv,
        env: {
          ...process.env,
          MALLOC_ARENA_MAX: process.env.MALLOC_ARENA_MAX ?? '2',
        },
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      })
    } catch (error) {
      reject(
        new WorkerUnavailableError(
          `Thumbnail worker could not fork: ${error instanceof Error ? error.message : String(error)}`
        )
      )
      return
    }

    let settled = false
    let errors = ''
    // Never let the stderr pipe alone keep the server alive on shutdown.
    const stderr = child.stderr as { unref?: () => void } | null
    stderr?.unref?.()
    child.stderr?.on('data', (chunk: Buffer) => {
      if (errors.length < 2000) errors += chunk.toString()
    })

    const startup = setTimeout(() => {
      if (settled) return
      settled = true
      reject(new WorkerUnavailableError('Thumbnail worker did not start'))
      try {
        child.kill('SIGKILL')
      } catch {
        // Already exited.
      }
    }, startupMs)
    startup.unref()

    child.on('message', (message: WorkerAnswer) => {
      if (message.ready) {
        if (settled) return
        settled = true
        clearTimeout(startup)
        if (workerState.ready !== ready) {
          try {
            child.kill('SIGTERM')
          } catch {
            // Already exited.
          }
          reject(
            new WorkerUnavailableError(
              'Thumbnail worker was replaced before starting'
            )
          )
          return
        }
        workerState.child = child
        if (workerState.pending.size === 0) unrefWorker(child)
        resolve(child)
        return
      }

      if (typeof message.id !== 'number') return
      const pending = workerState.pending.get(message.id)
      if (!pending || pending.child !== child) return
      workerState.pending.delete(message.id)
      clearTimeout(pending.timer)
      pending.cleanupAbort?.()

      if (workerState.pending.size === 0 && workerState.child === child) {
        scheduleIdleStop()
      }

      if ('result' in message) {
        const raw = message.result
        if (raw === null || raw === undefined) {
          pending.resolve(null)
        } else if (Buffer.isBuffer(raw)) {
          pending.resolve(raw)
        } else if (ArrayBuffer.isView(raw)) {
          pending.resolve(
            Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength)
          )
        } else {
          pending.reject(new Error('Thumbnail worker sent invalid output'))
        }
      } else {
        pending.reject(new Error(message.error ?? 'Thumbnail worker failed'))
      }
    })

    child.on('error', (error) => {
      clearTimeout(startup)
      if (!settled) {
        settled = true
        reject(
          new WorkerUnavailableError(
            `Thumbnail worker failed to start: ${error.message}`
          )
        )
      }
    })

    child.on('exit', (code, signal) => {
      clearTimeout(startup)
      const detail = errors ? `: ${errors.trim().split('\n').pop()}` : ''
      const message = `Thumbnail worker exited (${signal ?? code})${detail}`
      if (workerState.child === child) {
        clearIdleTimer()
        workerState.child = null
      }
      if (workerState.ready === ready) {
        workerState.ready = null
      }
      if (!settled) {
        settled = true
        reject(new WorkerUnavailableError(message))
      } else if (signal !== 'SIGTERM') {
        logger.debug(message)
      }
      failAllForChild(child, new WorkerLostError(message))
    })
  })

  workerState.ready = ready
  ready.catch(() => {
    if (workerState.ready === ready) workerState.ready = null
  })
  return ready
}

async function resizeInWorker(
  source: Buffer,
  width: number,
  signal?: AbortSignal
): Promise<Thumbnail> {
  if (signal?.aborted) return null
  let child = await startWorker()
  if (
    !child.connected ||
    child.exitCode !== null ||
    child.signalCode !== null
  ) {
    if (workerState.child === child) {
      workerState.child = null
      workerState.ready = null
    }
    child = await startWorker()
  }
  if (signal?.aborted) return null

  clearIdleTimer()
  refWorker(child)

  // The worker stops an image at this limit and answers with an error, which
  // is remembered like any other image that can't be resized. Only a worker
  // that hasn't answered by the limit plus the grace is stuck, and is killed.
  const requestMs = workerState.requestMs ?? MAX_SECONDS * 1000
  const graceMs = workerState.graceMs ?? WORKER_GRACE_MS
  const id = workerState.nextId++

  return new Promise<Thumbnail>((resolve, reject) => {
    const settleIdle = () => {
      if (workerState.pending.size === 0 && workerState.child === child) {
        scheduleIdleStop()
      }
    }

    const timer = setTimeout(() => {
      const entry = workerState.pending.get(id)
      if (!entry) return
      workerState.pending.delete(id)
      entry.cleanupAbort?.()
      reject(new WorkerLostError('Thumbnail worker stopped answering'))
      if (workerState.child === child) stopWorker(child, 'SIGKILL')
    }, requestMs + graceMs)

    let cleanupAbort: (() => void) | undefined
    if (signal) {
      const onAbort = () => {
        const entry = workerState.pending.get(id)
        if (!entry) return
        workerState.pending.delete(id)
        clearTimeout(timer)
        settleIdle()
        resolve(null)
      }
      signal.addEventListener('abort', onAbort, { once: true })
      cleanupAbort = () => signal.removeEventListener('abort', onAbort)
    }

    workerState.pending.set(id, {
      child,
      resolve,
      reject,
      timer,
      cleanupAbort,
    })

    const failSend = (error: unknown) => {
      const entry = workerState.pending.get(id)
      if (!entry) return
      workerState.pending.delete(id)
      clearTimeout(timer)
      entry.cleanupAbort?.()
      settleIdle()
      reject(
        new WorkerLostError(
          `Thumbnail worker could not be reached: ${error instanceof Error ? error.message : String(error)}`
        )
      )
    }

    try {
      child.send(
        {
          id,
          source,
          width,
          maxPixels: MAX_SOURCE_PIXELS,
          timeoutSeconds: requestMs / 1000,
        },
        (error) => {
          if (error) failSend(error)
        }
      )
    } catch (error) {
      failSend(error)
    }
  })
}

/**
 * The image library, loaded on first use: only thumbnails need it, and a
 * platform without its binary still serves originals. Its operation cache is
 * off. Every image here arrives as a new buffer, so the cache never answered
 * a request, and it held 50 MB once a library of video frames was shown.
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

/**
 * Decoding is CPU work on Node's small thread pool, which file reads share.
 * Leave it a thread, so a screen of new thumbnails doesn't stall other I/O.
 * A slot is held from reading the original to the finished copy, which also
 * bounds how many originals are in memory at once. Null when too many
 * resizes already wait.
 */
async function withResizeSlot<T>(run: () => Promise<T>): Promise<T | null> {
  const slots = Math.max(1, Math.min(3, availableParallelism() - 1))
  if (state.running >= slots) {
    if (state.waiting.length >= MAX_WAITING) return null
    await new Promise<void>((resolve) => state.waiting.push(resolve))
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

async function resizeInProcess(
  source: Buffer,
  width: number
): Promise<Thumbnail> {
  const sharp = await loadSharp()
  const image = sharp(source, {
    limitInputPixels: MAX_SOURCE_PIXELS,
    sequentialRead: true,
  })
  // An animated WebP or AVIF would lose its frames too.
  if (((await image.metadata()).pages ?? 1) > 1) return null
  return (
    image
      // Turn the pixels the way the camera recorded, as a browser shows them.
      .rotate()
      .resize({ width, withoutEnlargement: true })
      .webp({ quality: 75 })
      .timeout({ seconds: MAX_SECONDS })
      .toBuffer()
  )
}

async function resize(source: Buffer, width: number): Promise<Thumbnail> {
  const type = await fileTypeFromBuffer(source)
  if (!type || !RESIZABLE.has(type.mime)) return null
  if (!shouldUseWorker()) return resizeInProcess(source, width)
  try {
    return await resizeInWorker(source, width)
  } catch (error) {
    if (error instanceof WorkerUnavailableError) {
      logger.debug(
        'Thumbnail worker unavailable, falling back to in-process sharp',
        { error: error.message }
      )
      return resizeInProcess(source, width)
    }
    throw error
  }
}

/** Where a copy is made from: the stored bytes, unless a source is given. */
type Source = (file: { id: string; path: string }) => Promise<Buffer | null>

async function stored(file: { id: string; path: string }) {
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
  if (requesters.every((signal) => signal?.aborted)) return null
  const reason = (error: unknown) => ({
    fileId: file.id,
    error: error instanceof Error ? error.message : String(error),
  })
  let source: Buffer | null
  try {
    source = await load(file)
  } catch (error) {
    // Storage may answer next time, so this isn't remembered. The original's
    // own route reports what is wrong.
    logger.debug('Thumbnail source could not be read', reason(error))
    return null
  }
  if (requesters.every((signal) => signal?.aborted)) return null
  let thumbnail: Thumbnail = null
  if (source) {
    try {
      thumbnail = await resize(source, width)
    } catch (error) {
      // Every image the worker had when it went away lands here, not only
      // the one that may have caused it, so none of them is remembered.
      if (error instanceof WorkerLostError) {
        logger.debug('Thumbnail worker stopped before answering', reason(error))
        return null
      }
      logger.debug('Thumbnail could not be resized', reason(error))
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
 * image. Copies are kept in memory up to `CACHE_BYTES`, so a library's recent
 * thumbnails are made once, and so are the answers that an image can't be
 * resized. The last two reasons aren't kept: the next request tries again.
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
  if (making) {
    making.requesters.push(signal)
    return making.thumbnail
  }
  const requesters: Requesters = [signal]
  const thumbnail = withResizeSlot(() =>
    make(key, file, width, requesters, source ?? stored)
  ).finally(() => state.making.delete(key))
  state.making.set(key, { thumbnail, requesters })
  return thumbnail
}
