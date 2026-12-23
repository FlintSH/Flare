import { TRAY_ACTIVITY, setUploadActivity, uploadActivity } from './activity'
import {
  type ChunkResumeState,
  type UploadOptions,
  type UploadResponse,
  type UploadTransferOptions,
  abandonUploadSession,
  isUploadCancelled,
  isUploadPaused,
  partitionBySize,
  refusedForGood,
  stopsEveryUpload,
  uploadCancelled,
  uploadFile,
  uploadPaused,
} from './client'
import { folderSegmentsOf } from './drop-entries'
import { WHOLE_FILE_MAX_BYTES } from './part-size'
import { clearAccountResumeSessions } from './resume-store'
import { createSpeedMeter } from './speed'

/**
 * What a file was uploaded as, shown beside it: the settings in force when it
 * was added, so nothing about it is a surprise afterwards.
 */
export type TrayOutcome = {
  visibility: 'PUBLIC' | 'PRIVATE'
  /** Words for when it expires and what happens, or null when it never does. */
  expires: string | null
  password: boolean
  /** The folder it goes into, or null for none. */
  folder: { id: string; name: string } | null
}

export type TrayStatus =
  'held' | 'waiting' | 'sending' | 'paused' | 'done' | 'failed'

export type PauseState =
  | { readonly kind: 'none' }
  | { readonly kind: 'user' }
  | { readonly kind: 'offline' }
  | { readonly kind: 'error'; readonly key: number; readonly reason: string }

export type TrayFile = {
  readonly key: number
  /** Files added while others were still going share their batch. */
  readonly batch: number
  readonly name: string
  /** Relative path from a folder drop, e.g. `Photos/2026/shot.jpg`. */
  readonly relativePath?: string
  /** Display folder subpath from a folder drop, e.g. `Photos/2026`. */
  readonly folderPath?: string
  readonly size: number
  readonly type: string
  readonly status: TrayStatus
  readonly retrying?: boolean
  /** Bytes sent in the current attempt or preserved across a pause. */
  readonly uploaded: number
  /** Whole percent sent. */
  readonly progress: number
  /** Bytes per second while sending; null before it can be measured. */
  readonly speed: number | null
  /** True when resuming from already-uploaded parts. */
  readonly resumed?: boolean
  /** Why it failed, or what it waits for while held. */
  readonly reason?: string
  /** Failed for a reason trying again can't change, such as its type. */
  readonly final?: boolean
  readonly outcome?: TrayOutcome
  readonly result?: {
    /** Missing from servers that don't send it, which can't delete here. */
    readonly id?: string
    /** The share page. */
    readonly link: string
    readonly name: string
  }
}

export type TrayItemInput = {
  readonly file: File
  readonly relativePath?: string | null
  readonly options?: UploadOptions
  readonly outcome?: TrayOutcome
}

type Entry = {
  file: File | null
  options: UploadOptions | null
  resume: ChunkResumeState | null
}

/**
 * Finished files kept across older batches. The current active batch is never
 * truncated mid-flight, so a 1,000+ file folder drop keeps every file visible.
 */
const DEFAULT_KEPT = 5_000
const DEFAULT_CONCURRENCY = 6
const DEFAULT_PROGRESS_FLUSH_MS = 80
const MAX_TOTAL_PART_STREAMS = 8

export type TrayState = {
  readonly files: readonly TrayFile[]
  /** The newest batch, which Copy and Ctrl/⌘+C mean. */
  readonly batch: number
  /**
   * Monotonic counter bumped whenever work is added, released, retried, or
   * resumed, so UI surfaces can tell fresh work apart from deletions/clears.
   */
  readonly activityId: number
  /**
   * The failed file that stopped the line, which waits until it is retried
   * or removed; null while the line moves or when paused by user/offline.
   */
  readonly pausedBy: number | null
  /** Discriminated pause state for the queue. */
  readonly pause: PauseState
  /** Aggregate throughput in bytes/sec across all active uploads in the batch. */
  readonly speed: number | null
  /** Root folder created or targeted by the newest batch when dropping a folder. */
  readonly batchRootFolder: {
    readonly id: string
    readonly name: string
  } | null
}

export type TraySettled = {
  readonly uploaded: readonly UploadResponse[]
  readonly failure?: { readonly name: string; readonly reason: string }
}

export type TraySender = (
  file: File,
  options: UploadOptions,
  onProgress?: (uploaded: number) => void,
  signal?: AbortSignal,
  transfer?: UploadTransferOptions
) => Promise<UploadResponse>

export type UploadTrayConfig = {
  /** Maximum concurrent files uploading at once (default 6). */
  concurrency?: number
  /** Finished files retained across older batches (default 5,000). */
  maxKept?: number
  /** Coalescing window for byte-progress updates in ms (default 80; 0 = immediate). */
  progressFlushMs?: number
  /** Automatic retries per transient part/request error (default 4 when using default sender, 0 for custom mocks). */
  maxRetries?: number
  /** Base backoff in ms for retries (default 500). */
  retryBaseMs?: number
}

const NO_PAUSE: PauseState = { kind: 'none' }

const percent = (size: number, uploaded: number) =>
  size > 0 ? Math.min(100, Math.round((uploaded / size) * 100)) : 100

let activityIds = TRAY_ACTIVITY

/**
 * The Upload page's high-throughput transfer engine for the lifetime of the tab:
 * - Multi-file parallel uploads + sliding-window parallel parts for large files
 * - First-class pause and resume (per-file, whole-batch, offline auto-pause/resume)
 * - Preserves resumable chunk sessions across pauses, retries, and reloads
 * - Lazy previews (no eager 1,000-blob URL allocations) and coalesced progress updates
 */
export function createUploadTray(
  send: TraySender = uploadFile,
  config: UploadTrayConfig = {}
) {
  const maxConcurrent = Math.max(1, config.concurrency ?? DEFAULT_CONCURRENCY)
  const maxKept = Math.max(1, config.maxKept ?? DEFAULT_KEPT)
  const progressFlushMs =
    config.progressFlushMs ??
    (send === uploadFile ? DEFAULT_PROGRESS_FLUSH_MS : 0)
  const maxRetries = config.maxRetries ?? (send === uploadFile ? 4 : 0)
  const retryBaseMs = config.retryBaseMs ?? 500

  let files: TrayFile[] = []
  const indexByKey = new Map<number, number>()
  let batch = 0
  let activityId = 0
  let pause: PauseState = NO_PAUSE
  let batchSpeed: number | null = null
  let batchRootFolder: { readonly id: string; readonly name: string } | null =
    null
  let state: TrayState = {
    files,
    batch,
    activityId,
    pausedBy: null,
    pause,
    speed: null,
    batchRootFolder: null,
  }

  const entries = new Map<number, Entry>()
  const active = new Map<
    number,
    { controller: AbortController; chunked: boolean }
  >()
  // Bulk and automatic pauses must respect the same boundary as the file card.
  function finishing(key: number) {
    const idx = indexByKey.get(key)
    const file = idx === undefined ? undefined : files[idx]
    return (
      file?.status === 'sending' && !file.retrying && file.uploaded >= file.size
    )
  }
  const pauseIntents = new Set<number>()
  const autoPausedKeys = new Set<number>()
  const offlinePausedKeys = new Set<number>()
  const cancelIntents = new Set<number>()
  const watchers = new Set<() => void>()
  const settledWatchers = new Set<(settled: TraySettled) => void>()

  let keys = 0
  let owner: string | null = null
  let ownerEpoch = 0
  let shownActivityId = 0
  let runUploaded: UploadResponse[] = []
  let runFailure: TraySettled['failure'] = undefined
  let runActive = false

  let aggregateMeter = createSpeedMeter()
  let flushTimer: ReturnType<typeof setTimeout> | null = null
  let progressDirty = false

  const rebuildIndex = () => {
    indexByKey.clear()
    for (let i = 0; i < files.length; i++) indexByKey.set(files[i]!.key, i)
  }

  const computeBatchStats = () => {
    let total = 0
    let done = 0
    let failed = 0
    let sending = 0
    let paused = 0
    let waiting = 0
    let totalBytes = 0
    let uploadedBytes = 0
    let singleActive: TrayFile | null = null

    for (const item of files) {
      if (item.batch !== batch) continue
      total += 1
      totalBytes += item.size
      if (item.status === 'done') {
        done += 1
        uploadedBytes += item.size
      } else if (item.status === 'failed') {
        failed += 1
      } else if (item.status === 'sending') {
        sending += 1
        uploadedBytes += item.uploaded
        if (!singleActive) singleActive = item
      } else if (item.status === 'paused') {
        paused += 1
        uploadedBytes += item.uploaded
      } else if (item.status === 'waiting') {
        waiting += 1
      }
    }
    return {
      total,
      done,
      failed,
      sending,
      paused,
      waiting,
      totalBytes,
      uploadedBytes,
      singleActive,
    }
  }

  const syncActivity = () => {
    const stats = computeBatchStats()
    const hasActivity = stats.sending > 0
    const isPaused =
      !hasActivity &&
      (pause.kind === 'user' || pause.kind === 'offline' || stats.paused > 0)

    if (hasActivity) {
      if (!shownActivityId) shownActivityId = ++activityIds
      const single = stats.total === 1 && stats.singleActive
      const name = single
        ? single.name
        : `${stats.done} of ${stats.total} uploaded`
      const size = single ? single.size : stats.totalBytes
      const uploaded = single ? single.uploaded : stats.uploadedBytes
      setUploadActivity({
        file: {
          id: shownActivityId,
          name,
          size,
          uploaded,
          progress: uploaded ? percent(size, uploaded) : 0,
          speed: single ? single.speed : batchSpeed,
        },
        uploading: true,
        paused: false,
        batch: {
          done: stats.done,
          total: stats.total,
          active: stats.sending,
          failed: stats.failed,
        },
      })
    } else if (isPaused && stats.total > 0) {
      if (!shownActivityId) shownActivityId = ++activityIds
      setUploadActivity({
        file: {
          id: shownActivityId,
          name:
            pause.kind === 'offline'
              ? 'Offline · waiting to reconnect'
              : `Paused · ${stats.done} of ${stats.total} uploaded`,
          size: stats.totalBytes,
          uploaded: stats.uploadedBytes,
          progress: percent(stats.totalBytes, stats.uploadedBytes),
          speed: null,
        },
        uploading: false,
        paused: true,
        batch: {
          done: stats.done,
          total: stats.total,
          active: 0,
          failed: stats.failed,
        },
      })
    } else {
      const latest = uploadActivity.get()
      if (latest.file?.id === shownActivityId) {
        setUploadActivity({
          ...latest,
          uploading: false,
          paused: false,
        })
      }
      shownActivityId = 0
    }
  }

  const emit = () => {
    if (flushTimer !== null) {
      clearTimeout(flushTimer)
      flushTimer = null
    }
    progressDirty = false
    state = {
      files: [...files],
      batch,
      activityId,
      pausedBy: pause.kind === 'error' ? pause.key : null,
      pause,
      speed: active.size > 0 ? batchSpeed : null,
      batchRootFolder,
    }
    syncActivity()
    for (const watch of watchers) watch()
  }

  const scheduleProgressEmit = () => {
    if (progressFlushMs <= 0) {
      emit()
      return
    }
    progressDirty = true
    if (flushTimer !== null) return
    flushTimer = setTimeout(() => {
      flushTimer = null
      if (progressDirty) emit()
    }, progressFlushMs)
  }

  const mutateFile = (
    key: number,
    next: Partial<TrayFile>,
    immediate = true
  ) => {
    const idx = indexByKey.get(key)
    if (idx === undefined) return
    files[idx] = { ...files[idx]!, ...next }
    if (immediate) emit()
    else scheduleProgressEmit()
  }

  const dropKeys = (toRemove: ReadonlySet<number>, abandonSessions = false) => {
    if (!toRemove.size) return
    for (const key of toRemove) {
      const entry = entries.get(key)
      if (abandonSessions && entry?.resume) {
        abandonUploadSession(entry.resume.uploadId, owner)
      }
      entries.delete(key)
    }
    files = files.filter((item) => !toRemove.has(item.key))
    rebuildIndex()
    emit()
  }

  /**
   * Trims finished files from older batches beyond `maxKept` without ever
   * dropping files from the current batch while it is active.
   */
  const trim = () => {
    const finished = files.filter(({ status }) => status === 'done')
    if (finished.length <= maxKept) return
    const excess = finished.length - maxKept
    const candidates = finished.filter((item) => item.batch !== batch)
    const removable =
      candidates.length >= excess
        ? candidates.slice(0, excess)
        : finished.slice(0, excess)
    if (removable.length) dropKeys(new Set(removable.map(({ key }) => key)))
  }

  const inFlightBatch = () =>
    files.some(
      (item) =>
        item.batch === batch &&
        (item.status === 'waiting' ||
          item.status === 'held' ||
          item.status === 'sending' ||
          item.status === 'paused')
    )

  const settleIfIdle = () => {
    if (active.size > 0) return
    batchSpeed = null
    if (!runActive) return
    // Stay in runActive while more waiting files can still run.
    if (
      pause.kind === 'none' &&
      files.some((item) => item.status === 'waiting')
    )
      return
    runActive = false
    const uploaded = runUploaded
    const failure = runFailure
    runUploaded = []
    runFailure = undefined
    trim()
    emit()
    if (uploaded.length || failure) {
      const payload: TraySettled = failure
        ? { uploaded, failure }
        : { uploaded }
      for (const watch of settledWatchers) watch(payload)
    }
  }

  const partConcurrencyFor = () => {
    let chunkedCount = 0
    for (const item of active.values()) {
      if (item.chunked) chunkedCount += 1
    }
    return Math.max(
      2,
      Math.floor(MAX_TOTAL_PART_STREAMS / Math.max(1, chunkedCount))
    )
  }

  const measureAggregateSpeed = () => {
    const stats = computeBatchStats()
    const next = aggregateMeter(stats.uploadedBytes)
    if (next !== null) batchSpeed = next
  }

  const launchFile = (item: TrayFile, entry: Entry) => {
    if (!entry.file || !entry.options) return
    const epoch = ownerEpoch
    const file = entry.file
    const options = entry.options
    const key = item.key
    const controller = new AbortController()
    const chunked = file.size > WHOLE_FILE_MAX_BYTES || Boolean(entry.resume)
    active.set(key, { controller, chunked })

    if (!runActive) {
      runActive = true
      runUploaded = []
      runFailure = undefined
      aggregateMeter = createSpeedMeter()
    }

    const measure = createSpeedMeter()
    const initialBytes = entry.resume
      ? [...entry.resume.parts.values()].reduce((sum, p) => sum + p.size, 0)
      : 0

    mutateFile(
      key,
      {
        status: 'sending',
        retrying: false,
        uploaded: initialBytes,
        progress: percent(file.size, initialBytes),
        speed: measure(initialBytes),
        reason: undefined,
        final: undefined,
      },
      true
    )

    let backoffs = 0
    const transferOptions: UploadTransferOptions = {
      resume: entry.resume,
      accountId: owner,
      partConcurrency: partConcurrencyFor(),
      maxRetries,
      retryBaseMs,
      onBackoff: (waiting) => {
        if (epoch !== ownerEpoch) return
        // Several part workers can be waiting at once.
        backoffs += waiting ? 1 : -1
        if (!controller.signal.aborted)
          mutateFile(key, { retrying: backoffs > 0 })
      },
      onSession: (session, resumed) => {
        if (epoch !== ownerEpoch) return
        const currentEntry = entries.get(key)
        if (currentEntry) currentEntry.resume = session
        if (resumed) mutateFile(key, { resumed: true }, false)
      },
    }

    const onProgress = (bytes: number) => {
      if (epoch !== ownerEpoch || controller.signal.aborted) return
      const speed = measure(bytes)
      mutateFile(
        key,
        {
          status: 'sending',
          uploaded: bytes,
          progress: percent(file.size, bytes),
          speed,
        },
        false
      )
      measureAggregateSpeed()
      scheduleProgressEmit()
    }

    const promise =
      send === uploadFile
        ? send(file, options, onProgress, controller.signal, transferOptions)
        : send(file, options, onProgress, controller.signal)

    void promise
      .then((response) => {
        if (epoch !== ownerEpoch) return
        active.delete(key)
        runUploaded.push(response)
        // Release the File and any password as soon as upload finishes.
        entry.file = null
        entry.options = null
        entry.resume = null
        mutateFile(
          key,
          {
            status: 'done',
            uploaded: file.size,
            progress: 100,
            speed: null,
            resumed: undefined,
            result: {
              id: response.id,
              link: response.pageUrl || response.url,
              name: response.name,
            },
          },
          true
        )
        measureAggregateSpeed()
        pump()
      })
      .catch((error: unknown) => {
        if (epoch !== ownerEpoch) return
        active.delete(key)
        const wasPaused = pauseIntents.delete(key) || isUploadPaused(error)
        const wasCancelled =
          !wasPaused && (cancelIntents.delete(key) || isUploadCancelled(error))
        if (wasCancelled) {
          autoPausedKeys.delete(key)
          offlinePausedKeys.delete(key)
          entry.resume = null
          dropKeys(new Set([key]))
        } else if (wasPaused) {
          const wasErrorSibling = autoPausedKeys.delete(key)
          const offlineReconnected =
            pause.kind === 'none' && offlinePausedKeys.delete(key)
          const preservedBytes = entry.resume
            ? [...entry.resume.parts.values()].reduce(
                (sum, p) => sum + p.size,
                0
              )
            : 0
          mutateFile(
            key,
            {
              status:
                wasErrorSibling || offlineReconnected ? 'waiting' : 'paused',
              uploaded: preservedBytes,
              progress: percent(file.size, preservedBytes),
              speed: null,
              resumed: preservedBytes > 0 ? true : undefined,
            },
            true
          )
          if (offlineReconnected) pump()
        } else {
          autoPausedKeys.delete(key)
          offlinePausedKeys.delete(key)
          const reason =
            error instanceof Error ? error.message : 'Upload failed'
          const preservedBytes = entry.resume
            ? [...entry.resume.parts.values()].reduce(
                (sum, p) => sum + p.size,
                0
              )
            : 0
          runFailure = { name: file.name, reason }
          mutateFile(
            key,
            {
              status: 'failed',
              uploaded: preservedBytes,
              progress: percent(file.size, preservedBytes),
              speed: null,
              reason,
              final: refusedForGood(error),
            },
            true
          )
          if (stopsEveryUpload(error) && pause.kind === 'none') {
            pause = { kind: 'error', key, reason }
            // Pause any sibling in-flight transfers cleanly so they return to
            // waiting with their uploaded parts preserved instead of failing.
            for (const [siblingKey, sibling] of active.entries()) {
              if (finishing(siblingKey)) continue
              pauseIntents.add(siblingKey)
              autoPausedKeys.add(siblingKey)
              sibling.controller.abort(uploadPaused())
            }
            emit()
          }
        }
        pump()
      })
  }

  const pump = () => {
    if (pause.kind !== 'none') {
      settleIfIdle()
      return
    }
    while (active.size < maxConcurrent) {
      // Prioritize waiting files that already have partial progress to resume.
      let candidate: TrayFile | undefined
      for (const item of files) {
        if (item.status !== 'waiting') continue
        if (item.uploaded > 0) {
          candidate = item
          break
        }
        if (!candidate) candidate = item
      }
      if (!candidate) break
      const entry = entries.get(candidate.key)
      if (!entry?.file || !entry.options) {
        mutateFile(candidate.key, {
          status: 'failed',
          reason: 'File is no longer available.',
        })
        continue
      }
      launchFile(candidate, entry)
    }
    settleIfIdle()
  }

  const pauseAllActive = () => {
    for (const [activeKey, item] of active.entries()) {
      if (finishing(activeKey)) continue
      pauseIntents.add(activeKey)
      item.controller.abort(uploadPaused())
    }
  }

  const addItemsInternal = (
    items: readonly TrayItemInput[],
    maxSize: number | null,
    settings:
      | {
          options: UploadOptions
          outcome?: TrayOutcome
          rootFolder?: { id: string; name: string } | null
        }
      | { held: string }
  ) => {
    const sized = items.map((item) => ({ ...item, size: item.file.size }))
    const { fitting, tooLarge } = partitionBySize(sized, maxSize)
    if (!fitting.length) return tooLarge.map((item) => item.file)

    const nextBatch = inFlightBatch() ? batch : batch + 1
    if (nextBatch !== batch) {
      batch = nextBatch
      batchRootFolder =
        'options' in settings ? (settings.rootFolder ?? null) : null
      aggregateMeter = createSpeedMeter()
      batchSpeed = null
    } else if (
      'options' in settings &&
      settings.rootFolder &&
      !batchRootFolder
    ) {
      batchRootFolder = settings.rootFolder
    }

    const added: TrayFile[] = fitting.map((item) => {
      const key = ++keys
      const itemOptions =
        'options' in settings ? (item.options ?? settings.options) : null
      const itemOutcome =
        'options' in settings ? (item.outcome ?? settings.outcome) : undefined
      entries.set(key, {
        file: item.file,
        options: itemOptions,
        resume: null,
      })
      const segments = folderSegmentsOf(item.relativePath)
      return {
        key,
        batch,
        name: item.file.name,
        ...(item.relativePath && { relativePath: item.relativePath }),
        ...(segments.length > 0 && { folderPath: segments.join('/') }),
        size: item.file.size,
        type: item.file.type,
        status: 'held' in settings ? 'held' : 'waiting',
        reason: 'held' in settings ? settings.held : undefined,
        outcome: itemOutcome,
        uploaded: 0,
        progress: 0,
        speed: null,
      }
    })

    for (const row of added) {
      indexByKey.set(row.key, files.length)
      files.push(row)
    }
    activityId += 1
    emit()
    pump()
    return tooLarge.map((item) => item.file)
  }

  return {
    getState: () => state,

    /** Returns the live File handle while the file has not finished yet (for lazy previews). */
    fileFor(key: number): File | null {
      return entries.get(key)?.file ?? null
    },

    /**
     * Makes the tray the signed-in account's: another account's files,
     * links, passwords and resume pointers are dropped, and its uploads stopped.
     */
    claim(account: string) {
      if (owner === account) return
      if (owner !== null) {
        const previousOwner = owner
        ownerEpoch += 1
        for (const [activeKey, item] of active.entries()) {
          cancelIntents.add(activeKey)
          item.controller.abort(uploadCancelled())
        }
        active.clear()
        pauseIntents.clear()
        autoPausedKeys.clear()
        cancelIntents.clear()
        runActive = false
        runUploaded = []
        runFailure = undefined
        dropKeys(new Set(files.map(({ key }) => key)), true)
        clearAccountResumeSessions(previousOwner)
        offlinePausedKeys.clear()
        pause = NO_PAUSE
        batchRootFolder = null
        emit()
      }
      owner = account
    },

    /** Whether anything is still to be sent or paused, which leaving the tab would stop. */
    busy: () =>
      files.some(
        ({ status }) =>
          status === 'waiting' ||
          status === 'sending' ||
          status === 'held' ||
          status === 'paused'
      ),

    /** Records a change made to a sent file since, such as making it private. */
    amend(key: number, outcome: Partial<TrayOutcome>) {
      const idx = indexByKey.get(key)
      if (idx === undefined) return
      const item = files[idx]!
      if (!item.outcome) return
      mutateFile(key, { outcome: { ...item.outcome, ...outcome } })
    },

    subscribe(watch: () => void) {
      watchers.add(watch)
      return () => {
        watchers.delete(watch)
      }
    },

    /** Hears each run end: what arrived, and the failure that stopped it. */
    onSettled(watch: (settled: TraySettled) => void) {
      settledWatchers.add(watch)
      return () => {
        settledWatchers.delete(watch)
      }
    },

    /**
     * Adds flat files within the size limit and starts them. Without options they
     * are held, with the reason, until `release` gives them settings. Returns
     * the files over the limit.
     */
    add(
      selected: readonly File[],
      maxSize: number | null,
      settings:
        | {
            options: UploadOptions
            /** Unknown for a drop elsewhere, which the server settles. */
            outcome?: TrayOutcome
          }
        | { held: string }
    ) {
      return addItemsInternal(
        selected.map((file) => ({ file })),
        maxSize,
        settings
      )
    },

    /**
     * Adds items with per-file folder paths and options (used by folder drops
     * where each subfolder maps to its own VaultFolder ID).
     */
    addItems: addItemsInternal,

    /** Gives held files settings, or a new reason to wait. */
    release(
      settings:
        { options: UploadOptions; outcome?: TrayOutcome } | { held: string },
      overrides?: {
        folderByKey?: ReadonlyMap<
          number,
          { readonly id: string; readonly name: string }
        >
        rootFolder?: { readonly id: string; readonly name: string } | null
      }
    ) {
      const held = files.filter(({ status }) => status === 'held')
      if (!held.length) return
      if ('held' in settings) {
        if (held.every(({ reason }) => reason === settings.held)) return
        for (const item of held) {
          const idx = indexByKey.get(item.key)!
          files[idx] = { ...files[idx]!, reason: settings.held }
        }
        emit()
        return
      }
      if (overrides?.rootFolder) {
        batchRootFolder = overrides.rootFolder
      }
      for (const { key } of held) {
        const folder = overrides?.folderByKey?.get(key)
        const entry = entries.get(key)
        if (entry) {
          entry.options = folder
            ? { ...settings.options, folderId: folder.id }
            : settings.options
        }
        const idx = indexByKey.get(key)!
        const outcome =
          folder && settings.outcome
            ? { ...settings.outcome, folder }
            : settings.outcome
        files[idx] = {
          ...files[idx]!,
          status: 'waiting',
          reason: undefined,
          outcome,
        }
      }
      activityId += 1
      emit()
      pump()
    },

    /** Pauses one active or waiting file while keeping its uploaded parts alive. */
    pause(key: number) {
      offlinePausedKeys.delete(key)
      const idx = indexByKey.get(key)
      if (idx === undefined) return
      const item = files[idx]!
      if (item.status === 'sending') {
        if (finishing(key)) return
        pauseIntents.add(key)
        active.get(key)?.controller.abort(uploadPaused())
        return
      }
      if (item.status === 'waiting') {
        mutateFile(key, { status: 'paused', speed: null }, true)
      }
    },

    /** Resumes one paused file from its saved parts. */
    resume(key: number) {
      offlinePausedKeys.delete(key)
      const idx = indexByKey.get(key)
      if (idx === undefined) return
      const item = files[idx]!
      if (item.status !== 'paused') return
      if (pause.kind === 'user') pause = NO_PAUSE
      activityId += 1
      mutateFile(key, { status: 'waiting', reason: undefined }, true)
      pump()
    },

    /** Pauses the entire queue without discarding uploaded parts. */
    pauseAll() {
      offlinePausedKeys.clear()
      const hasWork = files.some(
        ({ status }) => status === 'sending' || status === 'waiting'
      )
      if (!hasWork && pause.kind === 'user') return
      pause = { kind: 'user' }
      pauseAllActive()
      emit()
    },

    /** Resumes the queue and every paused file (and retries an error-paused head). */
    resumeAll() {
      offlinePausedKeys.clear()
      const errorKey = pause.kind === 'error' ? pause.key : null
      pause = NO_PAUSE
      aggregateMeter = createSpeedMeter()
      batchSpeed = null
      let changed = false
      for (let i = 0; i < files.length; i++) {
        const item = files[i]!
        if (item.status === 'paused') {
          files[i] = { ...item, status: 'waiting', reason: undefined }
          changed = true
        } else if (
          errorKey !== null &&
          item.key === errorKey &&
          item.status === 'failed'
        ) {
          files[i] = {
            ...item,
            status: 'waiting',
            reason: undefined,
            final: undefined,
          }
          changed = true
        }
      }
      if (changed || errorKey !== null) {
        activityId += 1
        emit()
      } else {
        emit()
      }
      pump()
    },

    /**
     * Handles browser offline/online transitions automatically without
     * overwriting an explicit user pause or waking files the user manually
     * paused before connectivity dropped.
     */
    setOffline(offline: boolean) {
      if (offline) {
        if (!this.busy() || pause.kind !== 'none') return
        offlinePausedKeys.clear()
        for (const activeKey of active.keys()) {
          offlinePausedKeys.add(activeKey)
        }
        pause = { kind: 'offline' }
        pauseAllActive()
        emit()
        return
      }
      if (pause.kind !== 'offline') return
      pause = NO_PAUSE
      aggregateMeter = createSpeedMeter()
      batchSpeed = null
      for (let i = 0; i < files.length; i++) {
        const item = files[i]!
        if (item.status === 'paused' && offlinePausedKeys.delete(item.key)) {
          files[i] = { ...item, status: 'waiting', reason: undefined }
        }
      }
      emit()
      pump()
    },

    /** Stops a file that is waiting, paused, held, or sending, and frees its server parts. */
    cancel(key: number) {
      offlinePausedKeys.delete(key)
      const runningItem = active.get(key)
      if (runningItem) {
        if (finishing(key)) return
        cancelIntents.add(key)
        runningItem.controller.abort(uploadCancelled())
        return
      }
      dropKeys(new Set([key]), true)
      if (pause.kind === 'error' && pause.key === key) {
        pause = NO_PAUSE
        emit()
        pump()
      }
    },

    /** Cancels all pending, paused, held, and active files while keeping finished links. */
    cancelPending() {
      offlinePausedKeys.clear()
      for (const [activeKey, item] of active.entries()) {
        if (finishing(activeKey)) continue
        cancelIntents.add(activeKey)
        item.controller.abort(uploadCancelled())
      }
      const pendingKeys = new Set(
        files
          .filter(
            ({ status }) =>
              status === 'waiting' || status === 'paused' || status === 'held'
          )
          .map(({ key }) => key)
      )
      pause = NO_PAUSE
      dropKeys(pendingKeys, true)
      emit()
    },

    /** Sends a failed file again (resuming from saved parts if chunked), and frees the line. */
    retry(key: number) {
      const idx = indexByKey.get(key)
      if (idx === undefined) return
      const item = files[idx]!
      if (item.status !== 'failed') return
      if (pause.kind === 'error' && pause.key === key) {
        pause = NO_PAUSE
        // Also wake any sibling files that were auto-paused by that error.
        for (let i = 0; i < files.length; i++) {
          if (files[i]!.status === 'paused') {
            files[i] = { ...files[i]!, status: 'waiting', reason: undefined }
          }
        }
      }
      if (item.batch !== batch && !inFlightBatch()) {
        batch += 1
        batchRootFolder = item.outcome?.folder ?? null
        aggregateMeter = createSpeedMeter()
        batchSpeed = null
      }
      files[idx] = {
        ...item,
        batch,
        status: 'waiting',
        reason: undefined,
        final: undefined,
      }
      activityId += 1
      emit()
      pump()
    },

    /** Retries every retryable failed file in the list at once. */
    retryFailed() {
      const hasRetryable = files.some(
        (item) => item.status === 'failed' && !item.final
      )
      if (!hasRetryable && pause.kind !== 'error') return
      const hasCurrentRetryable = files.some(
        (item) =>
          item.batch === batch && item.status === 'failed' && !item.final
      )
      if (hasRetryable && !hasCurrentRetryable && !inFlightBatch()) {
        batch += 1
        batchRootFolder = null
        aggregateMeter = createSpeedMeter()
        batchSpeed = null
      }
      let changed = false
      if (pause.kind === 'error') {
        pause = NO_PAUSE
        changed = true
      }
      for (let i = 0; i < files.length; i++) {
        const item = files[i]!
        if (item.status === 'failed' && !item.final) {
          files[i] = {
            ...item,
            batch,
            status: 'waiting',
            reason: undefined,
            final: undefined,
          }
          changed = true
        } else if (item.status === 'paused' && changed) {
          files[i] = { ...item, status: 'waiting', reason: undefined }
        }
      }
      if (!changed) return
      activityId += 1
      emit()
      pump()
    },

    /** Forgets a file that isn't being sent; a removed failure frees the line. */
    remove(key: number) {
      const idx = indexByKey.get(key)
      if (idx === undefined) return
      const item = files[idx]!
      if (item.status === 'sending') return
      const wasErrorPause = pause.kind === 'error' && pause.key === key
      if (wasErrorPause) {
        pause = NO_PAUSE
        for (let i = 0; i < files.length; i++) {
          if (files[i]!.status === 'paused') {
            files[i] = { ...files[i]!, status: 'waiting', reason: undefined }
          }
        }
      }
      dropKeys(new Set([key]), true)
      if (wasErrorPause) pump()
    },

    /** Forgets a finished file deleted elsewhere (its sheet), by its id. */
    forgetFile(fileId: string) {
      const gone = files
        .filter((file) => file.status === 'done' && file.result?.id === fileId)
        .map(({ key }) => key)
      if (gone.length) dropKeys(new Set(gone))
    },

    /** Forgets every finished or failed file; anything still going stays. */
    clear() {
      const clearable = new Set(
        files
          .filter(({ status }) => status === 'done' || status === 'failed')
          .map(({ key }) => key)
      )
      if (pause.kind === 'error') {
        pause = NO_PAUSE
        for (let i = 0; i < files.length; i++) {
          if (files[i]!.status === 'paused') {
            files[i] = { ...files[i]!, status: 'waiting', reason: undefined }
          }
        }
      }
      dropKeys(clearable, true)
      if (!files.length) {
        batchRootFolder = null
        emit()
      }
      pump()
    },
  }
}

export type UploadTray = ReturnType<typeof createUploadTray>

let tray: UploadTray | null = null

/** This tab's tray, made on first use. */
export function uploadTray() {
  tray ??= createUploadTray()
  return tray
}
