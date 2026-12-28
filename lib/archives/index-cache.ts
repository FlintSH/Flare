import type { StorageProvider } from '@/lib/storage'
import { untilAborted } from '@/lib/storage/unanswered'

import { ArchiveIndex } from './archive-index'
import { type ByteSource, openByteSource } from './byte-source'
import { ArchiveError } from './errors'
import { GzipSeekIndex, inflateIndexed } from './gzip-reader'
import {
  ARCHIVE_BROWSE_LIMITS,
  type ArchiveFormat,
  archiveBasename,
} from './shared'
import { ARCHIVE_IDLE_MS, storageStalled } from './stream-slice'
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
  index: ArchiveIndex | null = null
  promise!: Promise<void>
  settled = false
  error: unknown = null
  lastSeen = Date.now()
  waiters = 0
  /** Abandoned or cleared: its failure says nothing about the archive. */
  dropped = false

  constructor(
    readonly ref: ArchiveSourceRef,
    readonly requester: string
  ) {}
}

const ready = new Map<
  string,
  { index: ArchiveIndex; bytes: number; idle: NodeJS.Timeout }
>()
let readyBytes = 0
const jobs = new Map<string, IndexJob>()
let running = 0
let queue: Array<() => void> = []
const failed = new Map<string, { error: unknown; until: number }>()

function dropJob(job: IndexJob, message: string, status: number) {
  job.dropped = true
  if (jobs.get(job.ref.key) === job) jobs.delete(job.ref.key)
  job.controller.abort(new ArchiveError(message, status))
}

export function clearArchiveIndexCache() {
  for (const job of [...jobs.values()])
    dropJob(job, 'Archive cache cleared.', 503)
  for (const key of ready.keys()) forget(key)
  failed.clear()
}

function rememberFailure(key: string, error: unknown) {
  const now = Date.now()
  for (const [oldKey, old] of failed) {
    if (old.until > now && failed.size < REMEMBERED_FAILURES) break
    failed.delete(oldKey)
  }
  // Re-inserting keeps the map ordered by expiry.
  failed.delete(key)
  failed.set(key, { error, until: now + ARCHIVE_INDEX_FAILURE_MS })
}

function recentFailure(key: string) {
  const entry = failed.get(key)
  if (!entry) return null
  if (entry.until > Date.now()) return entry.error
  failed.delete(key)
  return null
}

function forget(key: string) {
  const old = ready.get(key)
  if (!old) return
  clearTimeout(old.idle)
  ready.delete(key)
  readyBytes -= old.bytes
}

function remember(key: string, index: ArchiveIndex) {
  const bytes = index.memoryBytes
  // Listings are bounded while they're built; never let one exceed the cache.
  if (bytes > ARCHIVE_INDEX_CACHE_BYTES) return
  forget(key)
  for (const oldKey of ready.keys()) {
    if (readyBytes + bytes <= ARCHIVE_INDEX_CACHE_BYTES) break
    forget(oldKey)
  }
  const idle = setTimeout(forget, ARCHIVE_INDEX_IDLE_MS, key).unref()
  ready.set(key, { index, bytes, idle })
  readyBytes += bytes
}

async function acquireSlot(signal: AbortSignal) {
  signal.throwIfAborted()
  if (running < ARCHIVE_INDEX_CONCURRENCY) {
    running++
    return
  }
  await new Promise<void>((resolve, reject) => {
    const start = () => {
      signal.removeEventListener('abort', cancel)
      resolve()
    }
    const cancel = () => {
      queue = queue.filter((item) => item !== start)
      reject(signal.reason)
    }
    signal.addEventListener('abort', cancel, { once: true })
    queue.push(start)
  })
}

function releaseSlot() {
  const next = queue.shift()
  if (next) next()
  else running--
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
    try {
      await scanTar(new ChunkTarInput(decoded), index, context)
    } finally {
      await decoded.return(undefined)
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

async function runJob(job: IndexJob, watchdog: NodeJS.Timeout) {
  const { signal } = job.controller
  let acquired = false
  let deadline: NodeJS.Timeout | undefined
  try {
    await acquireSlot(signal)
    acquired = true
    // Slow but progressing reads end at the listing budget with a partial
    // listing; this deadline only stops a read that has stalled entirely.
    deadline = setTimeout(
      () => job.controller.abort(storageStalled()),
      ARCHIVE_BROWSE_LIMITS.scanMs + ARCHIVE_IDLE_MS
    )
    // An aborted job gives up its slot even if a storage call ignores it.
    const index = await untilAborted(
      (async () => {
        const source = await openByteSource(job.ref.storage, job.ref.path, {
          signal,
        })
        try {
          const built = new ArchiveIndex(job.ref.format, source.size)
          job.index = built
          await buildArchiveIndex(source, built, job.ref.name, signal)
          signal.throwIfAborted()
          built.complete = true
          return built
        } finally {
          await source.close().catch(() => {})
        }
      })(),
      signal
    )
    if (!job.dropped && !signal.aborted) remember(job.ref.key, index)
  } catch (error) {
    job.error = signal.aborted ? signal.reason : error
    if (!job.dropped) rememberFailure(job.ref.key, job.error)
  } finally {
    clearTimeout(deadline)
    if (acquired) releaseSlot()
    job.settled = true
    clearInterval(watchdog)
    if (jobs.get(job.ref.key) === job) jobs.delete(job.ref.key)
  }
}

function startJob(ref: ArchiveSourceRef, requester: string) {
  if (jobs.size >= ARCHIVE_INDEX_CONCURRENCY + QUEUED_INDEXES)
    throw new ArchiveError(
      'Flare is reading several archives right now. Try again shortly.',
      429
    )
  if (
    [...jobs.values()].filter((other) => other.requester === requester)
      .length >= ARCHIVE_INDEX_JOBS_PER_REQUESTER
  )
    throw new ArchiveError(
      'You’re opening several archives at once. Wait for one to finish loading, then try again.',
      429
    )
  const job = new IndexJob(ref, requester)
  jobs.set(ref.key, job)
  const watchdog = setInterval(() => {
    if (!job.waiters && Date.now() - job.lastSeen > ABANDONED_MS)
      dropJob(job, 'Nobody is waiting for this archive anymore.', 408)
  }, 5_000)
  watchdog.unref?.()
  job.promise = runJob(job, watchdog)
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
  const hit = ready.get(ref.key)
  if (hit) {
    // Refresh recency; Map iteration order doubles as the LRU order.
    ready.delete(ref.key)
    ready.set(ref.key, hit)
    hit.idle.refresh()
    return { index: hit.index, complete: true, cached: true }
  }
  let job = jobs.get(ref.key)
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
