import { NextRequest, NextResponse } from 'next/server'

import { once } from 'node:events'
import { ReadStream } from 'node:fs'
import type { Readable } from 'node:stream'

import {
  acquireFileStreamSlot,
  busyStreamResponse,
  fileRequester,
  isStreamAbort,
  toGuardedWebStream,
} from '@/lib/files/stream-guard'
import { loggers } from '@/lib/logger'
import { sanitizeFilename } from '@/lib/security/paths'
import { getStorageProvider } from '@/lib/storage'
import { isMissingObject } from '@/lib/storage/missing'
import {
  StorageTargetChangedError,
  getStorageProviderForTarget,
} from '@/lib/storage/target-provider'
import { findAvatar } from '@/lib/users/avatar'

const logger = loggers.files

const avatarHeaders = {
  'Content-Type': 'image/jpeg',
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'public, max-age=31536000, immutable',
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ filename: string }> }
) {
  if (request.signal.aborted) return new Response(null, { status: 204 })
  try {
    const { filename } = await params

    let safeFilename: string
    try {
      safeFilename = sanitizeFilename(filename)
    } catch {
      return new Response(null, { status: 400 })
    }

    const avatar = await findAvatar(safeFilename)
    if (!avatar) return new Response(null, { status: 404 })
    // Historical avatars have no provenance; keep their existing read behavior.
    // New uploads always resolve their captured target, never another backend.
    if (avatar.recorded && !avatar.target)
      return new Response(null, { status: 503 })
    const storageProvider = avatar.target
      ? await getStorageProviderForTarget(avatar.target)
      : await getStorageProvider()

    const publicUrl = await storageProvider.getPublicUrl(avatar.path)
    if (publicUrl) {
      return NextResponse.redirect(publicUrl)
    }

    if (request.method === 'HEAD') {
      const size = await storageProvider.getFileSize(
        avatar.path,
        request.signal
      )
      return new Response(null, {
        headers: { ...avatarHeaders, 'Content-Length': String(size) },
      })
    }

    const release = await acquireFileStreamSlot(
      fileRequester(request),
      request.signal
    )
    if (release === 'aborted') return new Response(null, { status: 204 })
    if (release === 'busy') return busyStreamResponse()

    let stream: Readable
    try {
      stream = await storageProvider.getFileStream(
        avatar.path,
        undefined,
        request.signal
      )
    } catch (error) {
      release()
      throw error
    }

    let failure: Error | null = stream.errored
    const onError = (error: Error) => {
      failure = error
    }
    const destroyStream = () => {
      if (stream.closed) stream.off('error', onError)
      else {
        stream.once('close', () => stream.off('error', onError))
        stream.destroy()
      }
      release()
    }
    stream.on('error', onError)
    stream.pause()
    try {
      if (request.signal.aborted) {
        destroyStream()
        return new Response(null, { status: 204 })
      }
      if (stream.destroyed)
        throw failure ?? new Error('Avatar stream closed before serving')
      if (stream instanceof ReadStream && stream.pending)
        await once(stream, 'open')
      if (failure) throw failure
      const body = toGuardedWebStream(stream, {
        signal: request.signal,
        onClose: release,
      })
      stream.off('error', onError)
      return new Response(body, { headers: avatarHeaders })
    } catch (error) {
      destroyStream()
      throw error
    }
  } catch (error) {
    if (request.signal.aborted || isStreamAbort(error))
      return new Response(null, { status: 204 })
    if (error instanceof StorageTargetChangedError)
      return new Response(null, { status: 503 })
    if (isMissingObject(error)) return new Response(null, { status: 404 })
    logger.error('Avatar serve error', error as Error, {
      filename: (await params).filename,
    })
    return new Response(null, { status: 500 })
  }
}
