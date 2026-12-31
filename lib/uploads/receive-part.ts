import { createHash } from 'node:crypto'

import type { AuthenticatedUser } from '@/lib/auth/api-auth'
import { prisma } from '@/lib/database/prisma'
import { readBody } from '@/lib/http/request'

import {
  LOCAL_MAX_PART_BYTES,
  assertAcceptsParts,
  getUploadStorage,
  recordUploadedPart,
  replaceLocalPart,
  requireUploadMetadata,
} from './chunks'
import { PROXY_MAX_PART_BYTES } from './defaults'
import { UploadError } from './options'

/** Stores the request's body as one part of an upload the account started. */
export async function receiveUploadPart(
  request: Request,
  user: AuthenticatedUser,
  uploadId: string,
  part: number
) {
  const metadata = await requireUploadMetadata(user, uploadId)
  assertAcceptsParts(metadata)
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
  return { etag, size }
}
