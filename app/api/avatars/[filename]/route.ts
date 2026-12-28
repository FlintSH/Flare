import {
  fileRequester,
  prepareSignal,
  withFileAdmission,
} from '@/lib/files/stream-guard'
import { sanitizeFilename } from '@/lib/security/paths'
import { getStorageProvider } from '@/lib/storage'
import { isMissingObject } from '@/lib/storage/missing'
import {
  StorageTargetChangedError,
  getStorageProviderForTarget,
} from '@/lib/storage/target-provider'
import { findAvatar } from '@/lib/users/avatar'
import { streamStorageObject } from '@/lib/utils/stream-object'

const avatarHeaders = {
  'Content-Type': 'image/jpeg',
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'public, max-age=31536000, immutable',
}

export async function GET(
  request: Request,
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
      const storage = avatar.target
        ? await getStorageProviderForTarget(avatar.target)
        : await getStorageProvider()

      if (request.method === 'HEAD') {
        const size = await storage.getFileSize(
          avatar.path,
          prepareSignal(request)
        )
        return new Response(null, {
          headers: { ...avatarHeaders, 'Content-Length': String(size) },
        })
      }

      return await streamStorageObject({
        request,
        storage,
        path: avatar.path,
        requester: fileRequester(request),
        headers: avatarHeaders,
      })
    } catch (error) {
      if (request.signal.aborted) return new Response(null, { status: 204 })
      if (error instanceof StorageTargetChangedError)
        return new Response(null, { status: 503 })
      if (isMissingObject(error)) return new Response(null, { status: 404 })
      throw error
    }
  })
}
