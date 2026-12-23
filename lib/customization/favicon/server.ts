import { createHash, randomBytes } from 'node:crypto'
import type { Readable } from 'node:stream'

import { applyConfigUpdate, getConfig, readConfig } from '@/lib/config'
import { lockSettings } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import {
  FILE_STREAM_LIMITS,
  acquireFileStreamSlot,
  busyStreamResponse,
  fileRequester,
  isStreamAbort,
  readBoundedStream,
  toGuardedWebStream,
} from '@/lib/files/stream-guard'
import { loggers } from '@/lib/logger'
import { getStorageProvider } from '@/lib/storage'
import { queueStorageDeletion } from '@/lib/storage/deletion'
import { isMissingObject } from '@/lib/storage/missing'
import { captureStorageTarget } from '@/lib/storage/targets'

import type { LastCheck } from '../store'
import {
  FAVICON_MAX_BYTES,
  FAVICON_TYPE,
  faviconAddress,
  faviconUrl,
  faviconVersion,
} from './index'

/** Where earlier versions kept every favicon, replacing it in place. */
const LEGACY_KEY = 'uploads/favicon.png'

/**
 * Each upload gets its own object, never written again, so a slow write or
 * delete for one upload can't change the image of another.
 */
function uploadKey(version: string) {
  return `uploads/favicons/${version}.png`
}

function contentVersion(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest('hex').slice(0, 16)
}

/** Cleanup jobs for the favicon belong to the instance, not an account. */
const OWNER = 'instance'

/**
 * Both places a saved address may name: its own object, and the shared one
 * of earlier versions.
 */
function possibleObjects(saved: string) {
  const version = faviconVersion(saved)
  return version ? [uploadKey(version), LEGACY_KEY] : [LEGACY_KEY]
}

/**
 * The objects to delete once `saved` is replaced. An address saved by an
 * earlier version names the shared object instead of its own; when storage
 * can't say which, both are queued, since deleting a missing object succeeds.
 */
async function objectsOf(
  storage: Awaited<ReturnType<typeof getStorageProvider>>,
  saved: string | null
): Promise<string[]> {
  if (!saved) return []
  const [own] = possibleObjects(saved)
  if (own === LEGACY_KEY) return [LEGACY_KEY]
  try {
    await storage.getFileSize(own)
    return [own]
  } catch (error) {
    return isMissingObject(error) ? [LEGACY_KEY] : possibleObjects(saved)
  }
}

/**
 * Saves `next` as the favicon address and queues the replaced image for
 * deletion in the same transaction. The settings lock orders concurrent
 * uploads and removals, so each replaced address is queued exactly once, and
 * the storage cleanup worker retries the deletion until storage accepts it.
 * Storage is read before the transaction, never while it holds the lock.
 */
async function replaceSavedFavicon(next: string | null, check?: LastCheck) {
  const storage = await getStorageProvider()
  const target = captureStorageTarget(storage)
  const expected = (await getConfig()).settings.appearance.favicon
  const expectedObjects = await objectsOf(storage, expected)
  await prisma.$transaction(async (tx) => {
    await lockSettings(tx)
    await check?.(tx)
    const previous = (await readConfig(tx)).settings.appearance.favicon
    await applyConfigUpdate(tx, { settings: { appearance: { favicon: next } } })
    if (!previous) return
    // Changed since the check: queue every place it may name. Neither holds
    // the favicon saved now.
    const keys =
      previous === expected ? expectedObjects : possibleObjects(previous)
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- deletions are queued inside the transaction, which runs one query at a time
    for (const key of keys) await queueStorageDeletion(tx, OWNER, key, target)
  })
}

/** Returns the address pages now link to. */
export async function saveFavicon(
  png: Buffer,
  check?: LastCheck
): Promise<string> {
  const version = randomBytes(8).toString('hex')
  const key = uploadKey(version)
  const url = faviconAddress(version)
  await (await getStorageProvider()).uploadFile(png, key, FAVICON_TYPE)
  try {
    await replaceSavedFavicon(url, check)
  } catch (error) {
    // Never saved, so nothing links to it.
    await (await getStorageProvider()).deleteFile(key).catch((cleanup) => {
      if (!isMissingObject(cleanup))
        loggers.files.warn('Could not delete an unsaved favicon', {
          key,
          error: cleanup,
        })
    })
    throw error
  }
  return url
}

/**
 * Stops linking the favicon, so pages fall back to Flare's own icon, and
 * queues its image for deletion. Removing a favicon that isn't there is no
 * error.
 */
export async function removeFavicon(check?: LastCheck): Promise<void> {
  await replaceSavedFavicon(null, check)
}

type ReadIconResult =
  | { kind: 'buffer'; bytes: Buffer }
  | { kind: 'stream'; stream: Readable; release: () => void }
  | { kind: 'head'; size: number }
  | { kind: 'busy' }
  | { kind: 'aborted' }

async function readIcon(
  key: string,
  request: Request,
  headWithoutBytes: boolean
): Promise<ReadIconResult | null> {
  const storage = await getStorageProvider()
  try {
    const size = await storage.getFileSize(
      key,
      AbortSignal.any([
        request.signal,
        AbortSignal.timeout(FILE_STREAM_LIMITS.prepareTimeoutMs),
      ])
    )
    if (
      headWithoutBytes ||
      (request.method === 'HEAD' && size > FAVICON_MAX_BYTES)
    )
      return { kind: 'head', size }
    // Earlier versions accepted any size; stream those instead of buffering.
    if (size > FAVICON_MAX_BYTES) {
      const release = await acquireFileStreamSlot(
        fileRequester(request),
        request.signal
      )
      if (release === 'aborted') return { kind: 'aborted' }
      if (release === 'busy') return { kind: 'busy' }
      try {
        const stream = await storage.getFileStream(
          key,
          undefined,
          request.signal
        )
        return { kind: 'stream', stream, release }
      } catch (error) {
        release()
        throw error
      }
    }
    const stream = await storage.getFileStream(key, undefined, request.signal)
    const bytes = await readBoundedStream(stream, {
      idleMs: 30_000,
      maxBytes: FAVICON_MAX_BYTES,
      signal: request.signal,
    })
    if (!bytes) return null
    return { kind: 'buffer', bytes }
  } catch (error) {
    if (request.signal.aborted || isStreamAbort(error))
      return { kind: 'aborted' }
    if (isMissingObject(error)) return null
    throw error
  }
}

function iconResponse(
  icon: ReadIconResult,
  current: boolean,
  request: Request
) {
  if (icon.kind === 'aborted') return new Response(null, { status: 204 })
  if (icon.kind === 'busy') return busyStreamResponse()
  const headers: Record<string, string> = {
    'Content-Type': FAVICON_TYPE,
    'Cache-Control': current
      ? 'public, max-age=31536000, immutable'
      : 'no-cache',
  }
  if (icon.kind === 'head')
    return new Response(null, {
      headers: { ...headers, 'Content-Length': String(icon.size) },
    })
  if (icon.kind === 'buffer')
    return new Response(
      request.method === 'HEAD' ? null : new Uint8Array(icon.bytes),
      {
        headers: { ...headers, 'Content-Length': String(icon.bytes.length) },
      }
    )
  icon.stream.pause()
  const body = toGuardedWebStream(icon.stream, {
    signal: request.signal,
    onClose: icon.release,
  })
  return new Response(body, { headers })
}

/**
 * A response may be cached for a year only when the requested version names
 * the image it sends, so neither an address saved by an earlier version nor
 * a request racing an upload can keep an old icon cached. Flare sends the
 * bytes itself, whatever the storage, so the icon gets this caching and loads
 * even where the storage address isn't reachable.
 */
export async function faviconResponse(request: Request): Promise<Response> {
  if (request.signal.aborted) return new Response(null, { status: 204 })
  const saved = (await getConfig()).settings.appearance.favicon
  if (!faviconUrl(saved)) return new Response(null, { status: 404 })
  const requested = new URL(request.url).searchParams.get('v')
  const version = faviconVersion(saved)
  const uploaded = version
    ? await readIcon(uploadKey(version), request, request.method === 'HEAD')
    : null
  if (uploaded) return iconResponse(uploaded, requested === version, request)
  // Saved by an earlier version: its address carries a hash of the shared
  // object's content, if anything.
  const legacy = await readIcon(
    LEGACY_KEY,
    request,
    request.method === 'HEAD' && !requested
  )
  if (!legacy) return new Response(null, { status: 404 })
  return iconResponse(
    legacy,
    legacy.kind === 'buffer' && requested === contentVersion(legacy.bytes),
    request
  )
}
