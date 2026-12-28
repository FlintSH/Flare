import { localFileBody } from '@/lib/files/sized-body'
import {
  acquireFileStreamSlot,
  busyStreamResponse,
  openGuardedStreamResponse,
  openOrRelease,
  prepareSignal,
} from '@/lib/files/stream-guard'
import type { ByteRange } from '@/lib/http/byte-range'
import type { StorageProvider } from '@/lib/storage'

export async function streamStorageObject({
  request,
  storage,
  path,
  requester,
  headers,
  status,
  range,
  local = false,
}: {
  request: Request
  storage: StorageProvider
  path: string
  requester: string | null
  headers: Record<string, string>
  status?: number
  range?: ByteRange | null
  local?: boolean
}): Promise<Response> {
  const release = await acquireFileStreamSlot(requester, request.signal)
  if (release === 'aborted') return new Response(null, { status: 204 })
  if (release === 'busy') return busyStreamResponse()

  const init = status !== undefined ? { status, headers } : { headers }
  if (local) {
    const file = localFileBody(storage, path, range ?? null, headers)
    if (file) {
      try {
        await file.check(prepareSignal(request))
        return new Response(file.body, init)
      } finally {
        release()
      }
    }
  }

  const stream = await openOrRelease(release, () =>
    storage.getFileStream(path, range ?? undefined, request.signal)
  )
  return openGuardedStreamResponse(request, stream, init, release)
}
