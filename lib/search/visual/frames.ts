import { fileTypeFromBuffer } from 'file-type'

import { loadSharp } from '@/lib/files/thumbnail'
import { videoStills } from '@/lib/files/video-poster'
import { getStorageProvider } from '@/lib/storage'

/** The square, in pixels, the model looks at. */
export const FRAME_SIZE = 224
/** Stills read from one video at most, spread through it. */
export const VIDEO_FRAMES = 8
/** Larger images are left out of visual search rather than read into memory. */
const MAX_IMAGE_BYTES = 64 * 1024 ** 2
/** Images past this many pixels are refused before they are decoded. */
const MAX_IMAGE_PIXELS = 100_000_000
/**
 * The stored type is the uploader's claim, so the bytes' own signature
 * decides. SVG is never rasterized: it can name other files.
 */
const DECODABLE = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
  'image/gif',
  'image/tiff',
])

/** Whether visual search reads this kind of file at all. */
export function visuallyIndexable(mimeType: string) {
  return (
    (mimeType.startsWith('image/') && mimeType !== 'image/svg+xml') ||
    mimeType.startsWith('video/')
  )
}

/**
 * Storage didn't give the bytes: it may be away for a while, so the file is
 * tried again later rather than recorded as unreadable.
 */
export class StorageUnavailable extends Error {
  constructor(cause: unknown) {
    super('The file could not be read from storage', { cause })
  }
}

class TooLarge extends Error {
  constructor() {
    super('Larger than 64 MB, which visual search does not read')
  }
}

async function readStored(path: string): Promise<Buffer> {
  const storage = await getStorageProvider()
  try {
    if ((await storage.getFileSize(path)) > MAX_IMAGE_BYTES)
      throw new TooLarge()
    const stream = await storage.getFileStream(path)
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of stream) {
      size += chunk.length
      if (size > MAX_IMAGE_BYTES) {
        stream.destroy()
        throw new TooLarge()
      }
      chunks.push(Buffer.from(chunk))
    }
    return Buffer.concat(chunks)
  } catch (error) {
    if (error instanceof TooLarge) throw error
    throw new StorageUnavailable(error)
  }
}

/**
 * An image as the model sees it: scaled to cover the square and cut to its
 * middle, turned upright, transparency on white. Throws, saying why, when it
 * can't be read; the reason is shown in Settings.
 */
async function imageFrame(path: string): Promise<Buffer> {
  const source = await readStored(path)
  const type = await fileTypeFromBuffer(source)
  if (!type || !DECODABLE.has(type.mime))
    throw new Error(
      type
        ? `Its contents are ${type.mime}, which visual search does not read`
        : 'Its contents are not an image visual search reads (JPEG, PNG, WebP, AVIF, GIF or TIFF)'
    )
  const sharp = await loadSharp()
  const pixels = await sharp(source, {
    limitInputPixels: MAX_IMAGE_PIXELS,
    // A GIF's first frame.
    animated: false,
  })
    .rotate()
    .flatten({ background: '#ffffff' })
    .resize(FRAME_SIZE, FRAME_SIZE, { fit: 'cover', kernel: 'cubic' })
    .removeAlpha()
    .toColourspace('srgb')
    .raw()
    .toBuffer()
    .catch(() => {
      throw new Error('The image could not be decoded')
    })
  if (pixels.length !== FRAME_SIZE * FRAME_SIZE * 3)
    throw new Error('The image could not be decoded')
  return pixels
}

/**
 * The frames visual search embeds for a stored file. Throws, saying why,
 * when it has nothing to read.
 */
export async function framesFor(file: {
  path: string
  mimeType: string
}): Promise<Buffer[]> {
  if (!file.mimeType.startsWith('video/')) return [await imageFrame(file.path)]
  const stills = await videoStills(file, VIDEO_FRAMES, FRAME_SIZE)
  if (!stills.length)
    throw new Error(
      'No frames could be taken from the video: it may be damaged, or ffmpeg missing'
    )
  return stills.map(({ pixels }) => pixels)
}
