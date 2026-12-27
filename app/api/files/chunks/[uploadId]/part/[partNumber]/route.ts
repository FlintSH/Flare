import { createHash } from 'node:crypto'

import { prisma } from '@/lib/database/prisma'
import { requireAccount } from '@/lib/http/access'
import { preflight } from '@/lib/http/cors'
import { readBody } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import {
  LOCAL_MAX_PART_BYTES,
  getUploadStorage,
  recordUploadedPart,
  replaceLocalPart,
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
  // Before any check of the body: a signed-out request gets 401.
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
  const tooLarge = `Upload parts must be at most ${routeCap === LOCAL_MAX_PART_BYTES ? '1 GB' : '64 MB'}.`

  // Upload bytes completely outside the database session lock so parallel parts
  // run at full disk/network speed without holding a PostgreSQL connection.
  let etag: string
  let size: number
  let sha256: string | undefined
  let version: number | undefined
  if (storage.uploadPartStream) {
    const hasher = createHash('sha256')
    // The DOM types leave out that a body can be iterated.
    const body = request.body as unknown as AsyncIterable<Uint8Array>
    const hashedStream = (async function* () {
      for await (const chunk of body) {
        hasher.update(chunk)
        yield chunk
      }
    })()
    const length = Number(request.headers.get('content-length'))
    try {
      const streamed = await storage.uploadPartStream(
        metadata.fileKey,
        metadata.s3UploadId,
        part,
        hashedStream,
        maxBytes,
        request.signal,
        length > 0
          ? {
              length,
              partSize: metadata.partSize,
              totalSize: metadata.totalSize,
            }
          : undefined,
        metadata.storageTarget?.provider === 'local'
          ? async (install) => {
              version = await replaceLocalPart(
                user,
                uploadId,
                part,
                metadata,
                install
              )
            }
          : undefined
      )
      etag = streamed.ETag
      size = streamed.size
      sha256 = hasher.digest('hex')
    } catch (error) {
      if (error instanceof Error && error.name === 'PartSizeLimitError')
        throw new UploadError(tooLarge, 413)
      throw error
    }
  } else {
    const buffer = await readBody(request, maxBytes, { tooLarge })
    size = buffer.byteLength
    sha256 = createHash('sha256').update(buffer).digest('hex')
    const result = await storage.uploadPart(
      metadata.fileKey,
      metadata.s3UploadId,
      part,
      buffer
    )
    etag = result.ETag
  }

  await recordUploadedPart(
    user,
    uploadId,
    part,
    etag,
    size,
    metadata,
    sha256,
    version
  )
  return { data: { etag } }
})

export const OPTIONS = preflight('token')
