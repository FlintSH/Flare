import { Readable } from 'node:stream'
import { createGunzip } from 'node:zlib'

import { getStorageProvider } from '@/lib/storage'
import { getStorageProviderForTarget } from '@/lib/storage/target-provider'
import { parseStorageTarget } from '@/lib/storage/targets'
import { untilAborted } from '@/lib/storage/unanswered'

import type { IndexedEntry } from './archive-index'
import { openByteSource } from './byte-source'
import { entryResponse, reserveEntryStream } from './entry-response'
import { ArchiveError } from './errors'
import {
  type ArchiveEntrySelector,
  type ArchiveSourceRef,
  findArchiveEntry,
  getArchiveIndex,
} from './index-cache'
import {
  ARCHIVE_BROWSE_LIMITS,
  type ArchiveListingProgress,
  detectArchiveFormat,
} from './shared'
import type { SourceFile } from './source'
import { ARCHIVE_IDLE_MS, storageStalled } from './stream-slice'

const PROGRESS_WAIT_MS = 750

export async function sourceStorage(file: Pick<SourceFile, 'storageTarget'>) {
  const target = parseStorageTarget(file.storageTarget)
  if (file.storageTarget !== null && !target)
    throw new ArchiveError(
      'The file has invalid storage provenance. Ask the operator to reconcile it.',
      409
    )
  // Historical files use the active provider, matching existing file downloads.
  // A recorded target never silently falls back to a different backend.
  return target ? getStorageProviderForTarget(target) : getStorageProvider()
}

/** The file's archive format, and its name with an extension that says so. */
export function archiveFormat(file: Pick<SourceFile, 'name' | 'mimeType'>) {
  const format = detectArchiveFormat(file.name, file.mimeType)
  if (!format)
    throw new ArchiveError('This archive format is not supported.', 415)
  const name = detectArchiveFormat(file.name)
    ? file.name
    : `${file.name}.${format === 'gzip' ? 'gz' : format}`
  return { format, name }
}

export async function archiveSourceRef(
  file: SourceFile
): Promise<ArchiveSourceRef> {
  const { format, name } = archiveFormat(file)
  const storage = await sourceStorage(file)
  return {
    // A historical file follows the active provider, which can change while
    // the database still has the same path and a null storage target.
    key: JSON.stringify([
      file.id,
      file.path,
      file.size,
      file.mimeType,
      name,
      file.storageTarget ?? storage.target,
    ]),
    storage,
    path: file.path,
    name,
    format,
  }
}

/**
 * Progress mode returns 202 with the entries found so far while the archive,
 * in any format, is queued or still being read; otherwise this waits.
 */
export async function archiveListing(
  ref: ArchiveSourceRef,
  options: {
    progress: boolean
    after: number
    /** At most this many entries, for a caller that reads a page at a time. */
    limit?: number
    signal: AbortSignal
    /** Whether the client takes gzip. */
    gzip?: boolean
    /** Account or IP address, for the per-requester indexing limit. */
    requester: string
    /** Checks access again. */
    confirm: () => Promise<void>
  }
) {
  const view = await getArchiveIndex(ref, {
    signal: options.signal,
    wait: options.progress ? PROGRESS_WAIT_MS : 'complete',
    requester: options.requester,
  })
  const whole = !options.after && options.limit === undefined
  const listing = view.complete && whole ? view.index?.packedListing() : null
  const packed = await listing
  // Access can change while this request waits for the archive to be read or
  // its listing to be packed. Confirm it before returning any entry names,
  // including partial progress.
  if (!view.cached || listing instanceof Promise) await options.confirm()
  if (!view.complete || !view.index) {
    const progress: ArchiveListingProgress = view.index?.progress(
      options.after,
      options.limit
    ) ?? {
      status: 'indexing',
      format: ref.format,
      archiveBytes: 0,
      bytesRead: 0,
      entries: [],
      entriesFound: 0,
    }
    return Response.json(
      { data: progress, success: true },
      { status: 202, headers: { 'Retry-After': '1' } }
    )
  }
  if (!packed)
    return Response.json({
      data: view.index.listing(options.after, options.limit),
      success: true,
    })
  if (options.gzip)
    return new Response(packed, {
      headers: {
        'Content-Type': 'application/json',
        'Content-Encoding': 'gzip',
        'Content-Length': String(packed.byteLength),
        Vary: 'Accept-Encoding',
      },
    })
  // Unpacked as it's sent, so clients without gzip don't each hold a copy.
  const plain = createGunzip()
  plain.end(packed)
  return new Response(Readable.toWeb(plain) as unknown as ReadableStream, {
    headers: { 'Content-Type': 'application/json' },
  })
}

/** Stream one file entry, honoring a single `Range` and inline media. */
export async function archiveEntry(
  ref: ArchiveSourceRef,
  selector: ArchiveEntrySelector,
  options: {
    request: Request
    requester: string
    inline: boolean
    confirm: () => Promise<void>
    audit: (entry: IndexedEntry, length: number) => Promise<void>
  }
) {
  if (
    'path' in selector &&
    (!selector.path || selector.path.length > ARCHIVE_BROWSE_LIMITS.pathLength)
  )
    throw new ArchiveError('Choose a valid archive entry.', 400)
  const { signal } = options.request
  const { index, entry, view } = await findArchiveEntry(ref, selector, {
    signal,
    requester: options.requester,
  })
  if (!view.cached) await options.confirm()
  const release = reserveEntryStream(options.requester)
  // Storage reads stop with the request. Preparing the response (opening the
  // source, detecting media, reading small entries) also has a deadline, so
  // stalled storage can't hold this request's stream slot.
  const reading = new AbortController()
  const stop = () => reading.abort(signal.reason)
  const finish = () => {
    signal.removeEventListener('abort', stop)
    release()
  }
  if (signal.aborted) stop()
  else signal.addEventListener('abort', stop, { once: true })
  const deadline = setTimeout(
    () => reading.abort(storageStalled()),
    ARCHIVE_IDLE_MS
  )
  try {
    return await untilAborted(
      (async () =>
        entryResponse({
          source: await openByteSource(ref.storage, ref.path, {
            size: index.archiveBytes,
            signal: reading.signal,
          }),
          index,
          entry,
          range: options.request.headers.get('range'),
          inline: options.inline,
          head: options.request.method === 'HEAD',
          release: finish,
          signal: reading.signal,
          // A continuation range (seeking or resuming) is not a new read.
          prepared: (start, length) =>
            start === 0 ? options.audit(entry, length) : Promise.resolve(),
        }))(),
      reading.signal
    )
  } catch (error) {
    finish()
    if (reading.signal.aborted && !signal.aborted) throw storageStalled()
    throw error
  } finally {
    clearTimeout(deadline)
  }
}
