import { fileTypeFromBuffer } from 'file-type'

import { getStorageProvider } from '@/lib/storage'

/** Larger images are not read into memory for indexing. */
export const MAX_INDEXED_IMAGE_BYTES = 64 * 1024 ** 2
/** Images past this many pixels are refused before they are decoded. */
export const MAX_INDEXED_IMAGE_PIXELS = 100_000_000

/**
 * Image types search indexing decodes. The stored type is the uploader's
 * claim, so the bytes' own signature decides. SVG is never rasterized: it
 * can name other files.
 */
const DECODABLE = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
  'image/gif',
  'image/tiff',
])

/**
 * Storage didn't give the bytes: it may be away for a while, so the file is
 * tried again later rather than recorded as unreadable.
 */
export class StorageUnavailable extends Error {
  constructor(cause: unknown) {
    super('The file could not be read from storage', { cause })
  }
}

/**
 * The bytes can't be read as an image: the same bytes give the same answer,
 * so trying again won't help.
 */
export class Unreadable extends Error {}

class TooLarge extends Unreadable {
  constructor(reader: string) {
    super(`Larger than 64 MB, which ${reader} does not read`)
  }
}

const READ_DEADLINE_MS = 60_000

/**
 * An image's bytes from storage, once its signature shows a type that can
 * be decoded. Throws `StorageUnavailable` when storage doesn't answer, and
 * an error saying why, naming `reader`, when the file isn't such an image.
 */
export async function readStoredImage(
  path: string,
  reader: string
): Promise<Buffer> {
  const storage = await getStorageProvider()
  const deadline = AbortSignal.timeout(READ_DEADLINE_MS)
  let source: Buffer
  try {
    if ((await storage.getFileSize(path, deadline)) > MAX_INDEXED_IMAGE_BYTES)
      throw new TooLarge(reader)
    const stream = await storage.getFileStream(path, undefined, deadline)
    const stop = () => stream.destroy(deadline.reason)
    if (deadline.aborted) stop()
    else deadline.addEventListener('abort', stop, { once: true })
    try {
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of stream) {
        size += chunk.length
        if (size > MAX_INDEXED_IMAGE_BYTES) {
          stream.destroy()
          throw new TooLarge(reader)
        }
        chunks.push(Buffer.from(chunk))
      }
      source = Buffer.concat(chunks)
    } finally {
      deadline.removeEventListener('abort', stop)
      stream.destroy()
    }
  } catch (error) {
    if (error instanceof TooLarge) throw error
    throw new StorageUnavailable(error)
  }
  const type = await fileTypeFromBuffer(source)
  if (!type || !DECODABLE.has(type.mime))
    throw new Unreadable(
      type
        ? `Its contents are ${type.mime}, which ${reader} does not read`
        : `Its contents are not an image ${reader} reads (JPEG, PNG, WebP, AVIF, GIF or TIFF)`
    )
  return source
}
