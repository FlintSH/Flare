import { markAuditOverload } from '@/lib/audit'
import {
  FILE_STREAM_LIMITS,
  acquireFileStreamSlot,
  toGuardedWebStream,
} from '@/lib/files/stream-guard'
import { HttpError } from '@/lib/http/errors'
import { getStorageProvider } from '@/lib/storage'

import { accountArchive, findExportedAccount } from './export-archive'

/** `flare-data-export-<milliseconds>.zip`, from when the export started. */
export const exportFilename = (startedAt: Date) =>
  `flare-data-export-${startedAt.getTime()}.zip`

function raceSignal<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    work.catch(() => {})
    return Promise.reject(signal.reason)
  }
  work.catch(() => {})
  let onAbort = () => {}
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason)
      signal.addEventListener('abort', onAbort, { once: true })
    }),
  ]).finally(() => signal.removeEventListener('abort', onAbort))
}

/**
 * The account's data export streamed as it is read, for API tokens and agents.
 * `signal` is the request's, so a client that leaves stops the export. The
 * Profile page prepares exports in the background instead (export-jobs.ts).
 */
export async function exportAccountData(
  userId: string,
  {
    signal,
    prepareTimeoutMs = FILE_STREAM_LIMITS.prepareTimeoutMs,
  }: { signal: AbortSignal; prepareTimeoutMs?: number }
): Promise<{ filename: string; body: ReadableStream<Uint8Array> }> {
  signal.throwIfAborted()
  // Finish account and storage lookups under a bounded deadline BEFORE taking
  // a shared download stream slot so a stalled database or cancelled client
  // never holds stream capacity.
  const prepareSignal = AbortSignal.any([
    signal,
    AbortSignal.timeout(prepareTimeoutMs),
  ])
  const account = await raceSignal(findExportedAccount(userId), prepareSignal)
  if (!account) throw new HttpError(404, 'User not found')
  const storage = await raceSignal(getStorageProvider(), prepareSignal)
  signal.throwIfAborted()

  const release = await acquireFileStreamSlot(`user:${userId}`, signal)
  if (release === 'aborted') {
    signal.throwIfAborted()
    throw Object.assign(new Error('Export aborted'), { name: 'AbortError' })
  }
  if (release === 'busy') {
    markAuditOverload()
    throw new HttpError(
      503,
      'Too many exports or file streams are open right now. Try again shortly.',
      { headers: { 'Cache-Control': 'no-store', 'Retry-After': '1' } }
    )
  }
  const stop = new AbortController()
  const onAbort = () => stop.abort(signal.reason)
  const cleanup = () => {
    signal.removeEventListener('abort', onAbort)
    if (!stop.signal.aborted) stop.abort()
    release()
  }
  try {
    // Recheck inside cleanup protection in case the caller aborted in the same
    // turn that granted the queued stream slot.
    if (signal.aborted) {
      stop.abort(signal.reason)
      signal.throwIfAborted()
    }
    signal.addEventListener('abort', onAbort, { once: true })
    const snapshotAt = new Date()
    const { archive } = accountArchive(account, {
      storage,
      snapshotAt,
      signal: stop.signal,
    })
    return {
      filename: exportFilename(snapshotAt),
      body: toGuardedWebStream(archive, {
        signal: stop.signal,
        onClose: cleanup,
      }),
    }
  } catch (error) {
    cleanup()
    throw error
  }
}
