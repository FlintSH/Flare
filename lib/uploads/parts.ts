import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'

import type { AuthenticatedUser } from '@/lib/auth/api-auth'
import { prisma } from '@/lib/database/prisma'

import {
  LOCAL_MAX_PART_BYTES,
  MAX_MULTIPART_PARTS,
  S3_PROXY_MAX_PART_BYTES,
  getUploadStorage,
  recordUploadedPart,
  requireUploadMetadata,
} from './chunks'
import { UploadError } from './options'

/** The part a request names, from 1. */
export function partNumberOf(value: string): number {
  const part = Number(value)
  if (!Number.isInteger(part) || part < 1 || part > MAX_MULTIPART_PARTS)
    throw new UploadError('Invalid part number.')
  return part
}

/**
 * Stores one part of a chunked upload from a request's body and records it.
 * `transfer` names the upload URL the session was opened through, if any.
 * The bytes are stored outside the session lock, so parts sent side by side
 * run at full disk and network speed without holding a database connection.
 */
export async function receiveUploadPart(
  request: Request,
  user: AuthenticatedUser,
  uploadId: string,
  part: number,
  transfer?: string
): Promise<{ etag: string }> {
  const { body } = request
  if (!body) throw new UploadError('No upload part provided.')
  const metadata = await requireUploadMetadata(
    user,
    uploadId,
    undefined,
    transfer
  )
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
    : S3_PROXY_MAX_PART_BYTES
  // Flare cut a transfer's file into parts itself, so it takes no others.
  const { totalSize, partSize = routeCap } = metadata
  if (transfer && part > Math.ceil(totalSize / partSize))
    throw new UploadError('Invalid part number.')
  const maxBytes = Math.min(totalSize, routeCap, transfer ? partSize : routeCap)
  const tooLarge = () =>
    new UploadError(
      `Upload parts must be at most ${
        maxBytes < routeCap && transfer
          ? `${maxBytes} bytes`
          : routeCap === LOCAL_MAX_PART_BYTES
            ? '1 GB'
            : '64 MB'
      }.`,
      413
    )

  let etag: string
  let size: number
  let sha256: string | undefined
  if (storage.uploadPartStream) {
    const hasher = createHash('sha256')
    let hashedBytes = 0
    const rawStream = Readable.fromWeb(
      body as unknown as Parameters<typeof Readable.fromWeb>[0]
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
        throw tooLarge()
      throw error
    }
  } else {
    const reader = body.getReader()
    const chunks: Uint8Array[] = []
    size = 0
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > maxBytes) {
          await reader.cancel()
          throw tooLarge()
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
  return { etag }
}
