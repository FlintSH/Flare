import { localFileBody } from '@/lib/files/sized-body'
import {
  acquireFileStreamSlot,
  busyStreamResponse,
  openGuardedStreamResponse,
  openOrRelease,
  prepareSignal,
} from '@/lib/files/stream-guard'
import { type ByteRange, parseByteRange } from '@/lib/http/byte-range'
import type { StorageProvider } from '@/lib/storage'

export async function serveStorageObject({
  request,
  storage,
  path,
  requester,
  headers,
  ranges = false,
  local = false,
}: {
  request: Request
  storage: StorageProvider
  path: string
  requester: string | null
  headers: Record<string, string>
  ranges?: boolean
  local?: boolean
}): Promise<Response> {
  let status: number | undefined
  let range: ByteRange | null = null
  let responseHeaders = headers
  if (ranges || request.method === 'HEAD') {
    const size = await storage.getFileSize(path, prepareSignal(request))
    if (ranges) {
      const parsed = parseByteRange(request.headers.get('range'), size)
      if (parsed === 'unsatisfiable')
        return new Response(null, {
          status: 416,
          headers: { ...headers, 'Content-Range': `bytes */${size}` },
        })
      range = parsed
      status = range ? 206 : 200
    }
    responseHeaders = {
      ...headers,
      'Content-Length': String(range ? range.end - range.start + 1 : size),
      ...(range && {
        'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
      }),
    }
    if (request.method === 'HEAD')
      return new Response(
        null,
        status !== undefined
          ? { status, headers: responseHeaders }
          : { headers: responseHeaders }
      )
  }

  const release = await acquireFileStreamSlot(requester, request.signal)
  if (release === 'aborted') return new Response(null, { status: 204 })
  if (release === 'busy') return busyStreamResponse()

  const init =
    status !== undefined
      ? { status, headers: responseHeaders }
      : { headers: responseHeaders }
  if (local) {
    const file = localFileBody(storage, path, range, responseHeaders)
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
