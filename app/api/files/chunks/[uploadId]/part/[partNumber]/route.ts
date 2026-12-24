import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'

import { prisma } from '@/lib/database/prisma'
import { requireAccount } from '@/lib/http/access'
import { preflight } from '@/lib/http/cors'
import { routes } from '@/lib/http/route'
import {
  LOCAL_MAX_PART_BYTES,
  getUploadStorage,
  recordUploadedPart,
  requireUploadMetadata,
  touchUploadSession,
} from '@/lib/uploads/chunks'
import { MAX_UPLOAD_PARTS, PROXY_MAX_PART_BYTES } from '@/lib/uploads/defaults'
import { uploadRoutes } from '@/lib/uploads/http'
import { UploadError } from '@/lib/uploads/options'

type Context = { params: Promise<{ uploadId: string; partNumber: string }> }
function validPart(value: string) {
  const part = Number(value)
  if (!Number.isInteger(part) || part < 1 || part > MAX_UPLOAD_PARTS)
    throw new UploadError('Invalid part number.')
  return part
}

const api = routes(
  '/api/files/chunks/[uploadId]/part/[partNumber]',
  uploadRoutes
)

export const GET = api(async (request, { params }: Context) => {
  const user = await requireAccount(request)
  const { uploadId, partNumber } = await params
  const part = validPart(partNumber)
  const metadata = await requireUploadMetadata(user, uploadId)
  const storage = await getUploadStorage(metadata)
  const url = await storage.getPresignedPartUploadUrl(
    metadata.fileKey,
    metadata.s3UploadId,
    part
  )
  await touchUploadSession(user, uploadId)
  return { data: { url } }
})

export const PUT = api(async (request, { params }: Context) => {
  // react-doctor-disable-next-line react-doctor/async-defer-await -- an unauthenticated request must get 401 before any body check
  const user = await requireAccount(request)
  const { uploadId, partNumber } = await params
  const part = validPart(partNumber)
  const metadata = await requireUploadMetadata(user, uploadId)
  if (!request.body) throw new UploadError('No upload part provided.')

  const storage = await getUploadStorage(metadata)
  // Fast pre-check before reading bytes so completed uploads fail immediately.
  if (
    await prisma.file.findFirst({
      where: { path: metadata.fileKey },
      select: { id: true },
    })
  )
    throw new UploadError('This upload is already complete.', 409)

  const routeCap = storage.uploadPartStream
    ? LOCAL_MAX_PART_BYTES
    : PROXY_MAX_PART_BYTES
  const maxBytes = Math.min(metadata.totalSize, routeCap)
  const limitLabel = routeCap === LOCAL_MAX_PART_BYTES ? '1 GB' : '64 MB'

  // Upload bytes completely outside the database session lock so parallel parts
  // run at full disk/network speed without holding a PostgreSQL connection.
  let etag: string
  let size: number
  let sha256: string | undefined
  if (storage.uploadPartStream) {
    const hasher = createHash('sha256')
    let hashedBytes = 0
    const rawStream = Readable.fromWeb(
      request.body as unknown as Parameters<typeof Readable.fromWeb>[0]
    )
    const hashedStream = Readable.from(
      (async function* () {
        for await (const chunk of rawStream) {
          const bytes =
            chunk instanceof Uint8Array
              ? chunk
              : ArrayBuffer.isView(chunk)
                ? new Uint8Array(
                    chunk.buffer,
                    chunk.byteOffset,
                    chunk.byteLength
                  )
                : Buffer.from(String(chunk))
          hasher.update(bytes)
          hashedBytes += bytes.byteLength
          yield chunk
        }
      })()
    )
    try {
      const streamed = await storage.uploadPartStream(
        metadata.fileKey,
        metadata.s3UploadId,
        part,
        hashedStream,
        maxBytes,
        request.signal
      )
      etag = streamed.ETag
      size = streamed.size
      if (hashedBytes === size) {
        sha256 = hasher.digest('hex')
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'PartSizeLimitError')
        throw new UploadError(
          `Upload parts must be at most ${limitLabel}.`,
          413
        )
      throw error
    }
  } else {
    const reader = request.body.getReader()
    const chunks: Uint8Array[] = []
    size = 0
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > maxBytes) {
          await reader.cancel()
          throw new UploadError(
            `Upload parts must be at most ${limitLabel}.`,
            413
          )
        }
        chunks.push(value)
      }
    } finally {
      reader.releaseLock()
    }
    const buffer = Buffer.concat(chunks)
    sha256 = createHash('sha256').update(buffer).digest('hex')
    const result = await storage.uploadPart(
      metadata.fileKey,
      metadata.s3UploadId,
      part,
      buffer
    )
    etag = result.ETag
  }

  await recordUploadedPart(user, uploadId, part, etag, size, metadata, sha256)
  return { data: { etag } }
})

export const OPTIONS = preflight('token')
