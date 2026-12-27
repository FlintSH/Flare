import type { StorageProvider } from '@/lib/storage'

import { ArchiveIndex } from './archive-index'
import { type ByteSource, openByteSource } from './byte-source'
import { ArchiveError } from './errors'
import { GzipSeekIndex, inflateIndexed } from './gzip-reader'
import {
  ARCHIVE_BROWSE_LIMITS,
  type ArchiveFormat,
  archiveBasename,
} from './shared'
import { ARCHIVE_IDLE_MS, rejectOnAbort, storageStalled } from './stream-slice'
import {
  ChunkTarInput,
  type ScanContext,
  ScanLimitReached,
  SourceTarInput,
  scanTar,
} from './tar-reader'
import { indexZip } from './zip-reader'

export interface ArchiveSourceRef {
  /** Changes whenever the record, its bytes, or its interpretation change. */
  key: string
  storage: StorageProvider
  path: string
  /** Name with a recognizable archive extension. */
  name: string
  format: ArchiveFormat
}

/** Approximate memory kept for finished indexes in each process. */
export const ARCHIVE_INDEX_CACHE_BYTES = 128 * 1024 ** 2
/** A finished index nobody opened for this long is dropped. */
export const ARCHIVE_INDEX_IDLE_MS = 10 * 60_000
/** Indexes being built at once per process; more wait in a short queue. */
export const ARCHIVE_INDEX_CONCURRENCY = 2
const QUEUED_INDEXES = 32
/** Unfinished indexes one account or IP address may have started at once. */
export const ARCHIVE_INDEX_JOBS_PER_REQUESTER = 4
const ABANDONED_MS = 30_000
/** Answer requests for an archive that just failed without reading it again. */
export const ARCHIVE_INDEX_FAILURE_MS = 30_000
const REMEMBERED_FAILURES = 1000

class IndexJob {
  readonly controller = new AbortController()
  readonly ref: ArchiveSourceRef
  readonly requester: string
  index: ArchiveIndex | null = null
  promise!: Promise<ArchiveIndex>
  settled = false
  error: unknown = null
  lastSeen = Date.now()
  waiters = 0
  /** Abandoned or cleared: its failure says nothing about the archive. */
  dropped = false

  constructor(ref: ArchiveSourceRef, requester: string) {
    this.ref = ref
    this.requester = requester
  }
}

interface CacheState {
  ready: Map<
    string,
    { index: ArchiveIndex; bytes: number; idle: NodeJS.Timeout }
  >
  bytes: number
  jobs: Map<string, IndexJob>
  running: number
  queue: Array<{ start: () => void; signal: AbortSignal }>
  failed: Map<string, { error: unknown; until: number }>
}

const state: CacheState = {
  ready: new Map(),
  bytes: 0,
  jobs: new Map(),
  running: 0,
  queue: [],
  failed: new Map(),
}

export function clearArchiveIndexCache() {
  const jobs = [...state.jobs.values()]
  state.jobs.clear()
  for (const job of jobs) {
    job.dropped = true
    job.controller.abort(new ArchiveError('Archive cache cleared.', 503))
  }
  for (const key of state.ready.keys()) forget(key)
  state.failed.clear()
}

function rememberFailure(key: string, error: unknown) {
  const now = Date.now()
  for (const [oldKey, old] of state.failed) {
    if (old.until > now && state.failed.size < REMEMBERED_FAILURES) break
    state.failed.delete(oldKey)
  }
  // Re-inserting keeps the map ordered by expiry.
  state.failed.delete(key)
  state.failed.set(key, { error, until: now + ARCHIVE_INDEX_FAILURE_MS })
}

function recentFailure(key: string) {
  const failed = state.failed.get(key)
  if (!failed) return null
  if (failed.until > Date.now()) return failed.error
  state.failed.delete(key)
  return null
}

function forget(key: string) {
  const old = state.ready.get(key)
  if (!old) return
  clearTimeout(old.idle)
  state.ready.delete(key)
  state.bytes -= old.bytes
}

function remember(key: string, index: ArchiveIndex) {
  const bytes = index.memoryBytes
  // Listings are bounded while they're built; never let one exceed the cache.
  if (bytes > ARCHIVE_INDEX_CACHE_BYTES) return
  forget(key)
  for (const oldKey of state.ready.keys()) {
    if (state.bytes + bytes <= ARCHIVE_INDEX_CACHE_BYTES) break
    forget(oldKey)
  }
  const idle = setTimeout(forget, ARCHIVE_INDEX_IDLE_MS, key).unref()
  state.ready.set(key, { index, bytes, idle })
  state.bytes += bytes
}

async function acquireSlot(signal: AbortSignal) {
  signal.throwIfAborted()
  if (state.running < ARCHIVE_INDEX_CONCURRENCY) {
    state.running++
    return
  }
  await new Promise<void>((resolve, reject) => {
    const waiter = {
      signal,
      start: () => {
        signal.removeEventListener('abort', cancel)
        resolve()
      },
    }
    const cancel = () => {
      state.queue = state.queue.filter((item) => item !== waiter)
      reject(signal.reason)
    }
    signal.addEventListener('abort', cancel, { once: true })
    state.queue.push(waiter)
  })
}

function releaseSlot() {
  const next = state.queue.shift()
  if (next) next.start()
  else state.running--
}

export async function buildArchiveIndex(
  source: ByteSource,
  index: ArchiveIndex,
  name: string,
  signal: AbortSignal,
  budget: { ms?: number; bytes?: number } = {}
) {
  const deadline = Date.now() + (budget.ms ?? ARCHIVE_BROWSE_LIMITS.scanMs)
  const scanBytes = budget.bytes ?? ARCHIVE_BROWSE_LIMITS.scanBytes
  const context: ScanContext = {
    signal,
    maxEntries: ARCHIVE_BROWSE_LIMITS.entries,
    tick() {
      if (Date.now() > deadline) throw new ScanLimitReached('time')
    },
  }
  if (index.format === 'zip')
    return indexZip(source, index, {
      entries: ARCHIVE_BROWSE_LIMITS.entries,
      directoryBytes: ARCHIVE_BROWSE_LIMITS.centralDirectoryBytes,
      signal,
    })
  if (index.format === 'tar')
    return scanTar(new SourceTarInput(source, index), index, context)
  if (!source.size)
    throw new ArchiveError('This compressed file is empty or incomplete.')
  index.gzip = new GzipSeekIndex()
  const decoded = inflateIndexed(
    await source.stream(0, source.size),
    index.gzip,
    {
      consumed(bytes) {
        index.bytesRead = bytes
      },
      tick(output) {
        signal.throwIfAborted()
        context.tick()
        if (output > scanBytes) throw new ScanLimitReached('size')
      },
    }
  )
  if (index.format === 'tar.gz') {
    const input = new ChunkTarInput(decoded)
    try {
      await scanTar(input, index, context)
    } finally {
      await input.close()
    }
    return
  }
  // A GZIP holds one file; its name follows the archive, as on extraction.
  let size = 0
  let issue: 'damaged' | 'incomplete' | undefined
  try {
    for await (const chunk of decoded) size += chunk.length
  } catch (error) {
    if (error instanceof ScanLimitReached) {
      // The real size is unknown, so never serve the part read as the file.
      index.truncated = error.reason
      issue = 'incomplete'
    } else if (error instanceof ArchiveError && size && !signal.aborted) {
      index.truncated = 'damaged'
      issue = 'damaged'
    } else throw error
  }
  index.add({
    path: archiveBasename(name),
    type: 'file',
    size,
    ...(issue ? { issue } : {}),
    offset: 0,
  })
}

async function readArchive(job: IndexJob) {
  const { signal } = job.controller
  const source = await openByteSource(job.ref.storage, job.ref.path, {
    signal,
  })
  try {
    const index = new ArchiveIndex(job.ref.format, source.size)
    job.index = index
    await buildArchiveIndex(source, index, job.ref.name, signal)
    signal.throwIfAborted()
    index.complete = true
    return index
  } finally {
    await source.close().catch(() => {})
  }
}

async function runJob(job: IndexJob) {
  const { signal } = job.controller
  await acquireSlot(signal)
  // Slow but progressing reads end at the listing budget with a partial
  // listing; this deadline only stops a read that has stalled entirely.
  const deadline = setTimeout(
    () => job.controller.abort(storageStalled()),
    ARCHIVE_BROWSE_LIMITS.scanMs + ARCHIVE_IDLE_MS
  )
  try {
    // An aborted job gives up its slot even if a storage call ignores it.
    return await Promise.race([readArchive(job), rejectOnAbort(signal)])
  } finally {
    clearTimeout(deadline)
    releaseSlot()
  }
}

function startJob(ref: ArchiveSourceRef, requester: string) {
  if (state.jobs.size >= ARCHIVE_INDEX_CONCURRENCY + QUEUED_INDEXES)
    throw new ArchiveError(
      'Flare is reading several archives right now. Try again shortly.',
      429
    )
  let started = 0
  for (const other of state.jobs.values())
    if (other.requester === requester) started++
  if (started >= ARCHIVE_INDEX_JOBS_PER_REQUESTER)
    throw new ArchiveError(
      'You’re opening several archives at once. Wait for one to finish loading, then try again.',
      429
    )
  const job = new IndexJob(ref, requester)
  state.jobs.set(ref.key, job)
  const watchdog = setInterval(() => {
    if (!job.waiters && Date.now() - job.lastSeen > ABANDONED_MS) {
      job.dropped = true
      if (state.jobs.get(ref.key) === job) state.jobs.delete(ref.key)
      job.controller.abort(
        new ArchiveError('Nobody is waiting for this archive anymore.', 408)
      )
    }
  }, 5_000)
  watchdog.unref?.()
  job.promise = runJob(job)
    .then(
      (index) => {
        if (!job.dropped && !job.controller.signal.aborted) {
          remember(ref.key, index)
        }
        return index
      },
      (error) => {
        job.error = job.controller.signal.aborted
          ? job.controller.signal.reason
          : error
        if (!job.dropped) rememberFailure(ref.key, job.error)
        throw job.error
      }
    )
    .finally(() => {
      job.settled = true
      clearInterval(watchdog)
      if (state.jobs.get(ref.key) === job) state.jobs.delete(ref.key)
    })
  job.promise.catch(() => {})
  return job
}

function settleWithin(
  promise: Promise<unknown>,
  wait: number | 'complete',
  signal: AbortSignal
) {
  return new Promise<void>((resolve, reject) => {
    const timer =
      wait === 'complete' ? null : setTimeout(done, Math.max(0, wait))
    function done() {
      if (timer) clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      resolve()
    }
    function abort() {
      if (timer) clearTimeout(timer)
      reject(signal.reason)
    }
    if (signal.aborted) return abort()
    signal.addEventListener('abort', abort, { once: true })
    promise.then(done, done)
  })
}

export interface ArchiveIndexView {
  /** Null while the job is still queued. */
  index: ArchiveIndex | null
  complete: boolean
  /** True when the finished index was already in memory. */
  cached: boolean
}

/**
 * Return the archive index, starting or joining the one shared job that builds
 * it. With a numeric `wait`, a partial index is returned after that many ms.
 */
export async function getArchiveIndex(
  ref: ArchiveSourceRef,
  options: {
    signal: AbortSignal
    wait: number | 'complete'
    /** Account or IP address that would start a new job. */
    requester: string
  }
): Promise<ArchiveIndexView> {
  const ready = state.ready.get(ref.key)
  if (ready) {
    // Refresh recency; Map iteration order doubles as the LRU order.
    state.ready.delete(ref.key)
    state.ready.set(ref.key, ready)
    ready.idle.refresh()
    return { index: ready.index, complete: true, cached: true }
  }
  let job = state.jobs.get(ref.key)
  if (!job) {
    const failure = recentFailure(ref.key)
    if (failure) throw failure
    job = startJob(ref, options.requester)
  }
  job.lastSeen = Date.now()
  job.waiters++
  try {
    await settleWithin(job.promise, options.wait, options.signal)
  } finally {
    job.waiters--
    job.lastSeen = Date.now()
  }
  if (job.error) throw job.error
  return { index: job.index, complete: job.settled, cached: false }
}

/** A file entry by exact path, or by its position in the listing. */
export type ArchiveEntrySelector = { path: string } | { position: number }

function select(index: ArchiveIndex | null, selector: ArchiveEntrySelector) {
  if (!index) return undefined
  if ('path' in selector) return index.find(selector.path)
  const entry = index.entries[selector.position]
  return entry?.type === 'file' ? entry : undefined
}

/** Find a file entry, waiting for more of the index only when necessary. */
export async function findArchiveEntry(
  ref: ArchiveSourceRef,
  selector: ArchiveEntrySelector,
  options: { signal: AbortSignal; requester: string }
) {
  // A position is stable as soon as it appears. A later member can still
  // replace a path until the scan ends.
  let view = await getArchiveIndex(ref, {
    ...options,
    wait: 'path' in selector ? 'complete' : 0,
  })
  let entry = select(view.index, selector)
  if (!entry && !view.complete) {
    view = await getArchiveIndex(ref, { ...options, wait: 'complete' })
    entry = select(view.index, selector)
  }
  if (!entry || !view.index)
    throw new ArchiveError('Archive entry not found.', 404)
  return { index: view.index, entry, view }
}
