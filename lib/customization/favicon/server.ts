import { createHash, randomBytes } from 'node:crypto'

import { applyConfigUpdate, getConfig, readConfig } from '@/lib/config'
import { lockSettings } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import {
  FILE_STREAM_LIMITS,
  acquireFileStreamSlot,
  busyStreamResponse,
  fileRequester,
  openGuardedStreamResponse,
  readBoundedStream,
} from '@/lib/files/stream-guard'
import { loggers } from '@/lib/logger'
import { getStorageProvider } from '@/lib/storage'
import { queueStorageDeletion } from '@/lib/storage/deletion'
import { isMissingObject } from '@/lib/storage/missing'
import { captureStorageTarget } from '@/lib/storage/targets'

import {
  FAVICON_MAX_BYTES,
  FAVICON_TYPE,
  faviconAddress,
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
 * Saves `next` as the favicon address and queues the replaced image for
 * deletion in the same transaction. The settings lock orders concurrent
 * uploads and removals, and the storage cleanup worker retries the deletion
 * until storage accepts it. Deleting a missing object succeeds, so every
 * place the replaced address may name is queued.
 */
async function replaceSavedFavicon(next: string | null) {
  const target = captureStorageTarget(await getStorageProvider())
  await prisma.$transaction(async (tx) => {
    await lockSettings(tx)
    const previous = (await readConfig(tx)).settings.appearance.favicon
    await applyConfigUpdate(tx, { settings: { appearance: { favicon: next } } })
    if (!previous) return
    for (const key of possibleObjects(previous))
      await queueStorageDeletion(tx, OWNER, key, target)
  })
}

/** Returns the address pages now link to. */
export async function saveFavicon(png: Buffer): Promise<string> {
  const version = randomBytes(8).toString('hex')
  const key = uploadKey(version)
  const url = faviconAddress(version)
  await (await getStorageProvider()).uploadFile(png, key, FAVICON_TYPE)
  try {
    await replaceSavedFavicon(url)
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
export async function removeFavicon(): Promise<void> {
  await replaceSavedFavicon(null)
}

/**
 * An icon in storage, without its bytes when only its size was asked for or
 * when it is over today's limit.
 */
async function readIcon(
  key: string,
  request: Request,
  sizeOnly = false
): Promise<{ size: number; bytes?: Buffer } | null> {
  const signal = AbortSignal.any([
    request.signal,
    AbortSignal.timeout(FILE_STREAM_LIMITS.prepareTimeoutMs),
  ])
  const storage = await getStorageProvider()
  try {
    const size = await storage.getFileSize(key, signal)
    if (sizeOnly || size > FAVICON_MAX_BYTES) return { size }
    const stream = await storage.getFileStream(key, undefined, signal)
    const bytes = await readBoundedStream(stream, {
      maxBytes: FAVICON_MAX_BYTES,
      signal,
    })
    return bytes && { size: bytes.length, bytes }
  } catch (error) {
    if (isMissingObject(error)) return null
    throw error
  }
}

/** Earlier versions stored icons of any size; a large one is streamed. */
async function streamLegacyIcon(request: Request, headers: HeadersInit) {
  const release = await acquireFileStreamSlot(
    fileRequester(request),
    request.signal
  )
  if (release === 'aborted') return new Response(null, { status: 204 })
  if (release === 'busy') return busyStreamResponse()
  try {
    const storage = await getStorageProvider()
    const stream = await storage.getFileStream(
      LEGACY_KEY,
      undefined,
      request.signal
    )
    return await openGuardedStreamResponse(
      request,
      stream,
      { headers },
      release
    )
  } catch (error) {
    release()
    throw error
  }
}

/**
 * A response may be cached for a year only when the requested version names
 * the image it sends, so neither an address saved by an earlier version nor
 * a request racing an upload can keep an old icon cached. Flare sends the
 * bytes itself, whatever the storage, so the icon gets this caching and loads
 * even where the storage address isn't reachable.
 */
export async function faviconResponse(request: Request): Promise<Response> {
  const saved = (await getConfig()).settings.appearance.favicon
  if (!saved) return new Response(null, { status: 404 })
  const head = request.method === 'HEAD'
  const requested = new URL(request.url).searchParams.get('v')
  const version = faviconVersion(saved)
  let icon = version ? await readIcon(uploadKey(version), request, head) : null
  let current = requested === version
  if (!icon) {
    // Saved by an earlier version: its address carries a hash of the shared
    // object's content, if anything.
    icon = await readIcon(LEGACY_KEY, request)
    current = !!icon?.bytes && requested === contentVersion(icon.bytes)
  }
  if (!icon) return new Response(null, { status: 404 })
  const headers = {
    'Content-Type': FAVICON_TYPE,
    'Content-Length': String(icon.size),
    'Cache-Control': current
      ? 'public, max-age=31536000, immutable'
      : 'no-cache',
  }
  if (head) return new Response(null, { headers })
  if (!icon.bytes) return streamLegacyIcon(request, headers)
  return new Response(new Uint8Array(icon.bytes), { headers })
}
