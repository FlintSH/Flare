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

async function readStored(path: string): Promise<Buffer | null> {
  const storage = await getStorageProvider()
  if ((await storage.getFileSize(path)) > MAX_IMAGE_BYTES) return null
  const stream = await storage.getFileStream(path)
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of stream) {
    size += chunk.length
    if (size > MAX_IMAGE_BYTES) {
      stream.destroy()
      return null
    }
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}

/**
 * An image as the model sees it: scaled to cover the square and cut to its
 * middle, turned upright, transparency on white. Null when it can't be read.
 */
async function imageFrame(path: string): Promise<Buffer | null> {
  const source = await readStored(path)
  if (!source) return null
  const type = await fileTypeFromBuffer(source)
  if (!type || !DECODABLE.has(type.mime)) return null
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
  return pixels.length === FRAME_SIZE * FRAME_SIZE * 3 ? pixels : null
}

/** The frames visual search embeds for a stored file: none when it has nothing to read. */
export async function framesFor(file: {
  path: string
  mimeType: string
}): Promise<Buffer[]> {
  if (file.mimeType.startsWith('video/'))
    return (await videoStills(file, VIDEO_FRAMES, FRAME_SIZE)).map(
      ({ pixels }) => pixels
    )
  const frame = await imageFrame(file.path)
  return frame ? [frame] : []
}
