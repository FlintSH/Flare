import { NextRequest, NextResponse } from 'next/server'

import type { Readable } from 'node:stream'

import {
  FILE_STREAM_LIMITS,
  acquireFileStreamSlot,
  busyStreamResponse,
  fileRequester,
  isStreamAbort,
  openGuardedStreamResponse,
  withFileAdmission,
} from '@/lib/files/stream-guard'
import { keepContentLength } from '@/lib/http/content-length'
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
  return withFileAdmission(request, async () => {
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
          AbortSignal.any([
            request.signal,
            AbortSignal.timeout(FILE_STREAM_LIMITS.prepareTimeoutMs),
          ])
        )
        return keepContentLength(
          new Response(null, {
            headers: { ...avatarHeaders, 'Content-Length': String(size) },
          })
        )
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

      return keepContentLength(
        await openGuardedStreamResponse(
          request,
          stream,
          { headers: avatarHeaders },
          release
        )
      )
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
  })
}
