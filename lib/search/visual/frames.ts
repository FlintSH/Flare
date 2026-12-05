import {
  MAX_INDEXED_IMAGE_PIXELS,
  readStoredImage,
} from '@/lib/files/stored-image'
import { loadSharp } from '@/lib/files/thumbnail'
import { videoStills } from '@/lib/files/video-poster'

export { StorageUnavailable } from '@/lib/files/stored-image'

/** The square, in pixels, the model looks at. */
export const FRAME_SIZE = 224
/** Stills read from one video at most, spread through it. */
export const VIDEO_FRAMES = 8

/** Whether visual search reads this kind of file at all. */
export function visuallyIndexable(mimeType: string) {
  return (
    (mimeType.startsWith('image/') && mimeType !== 'image/svg+xml') ||
    mimeType.startsWith('video/')
  )
}

/**
 * An image as the model sees it: scaled to cover the square and cut to its
 * middle, turned upright, transparency on white. Throws, saying why, when it
 * can't be read; the reason is shown in Settings.
 */
async function imageFrame(path: string): Promise<Buffer> {
  const [source, sharp] = await Promise.all([
    readStoredImage(path, 'visual search'),
    loadSharp(),
  ])
  const pixels = await sharp(source, {
    limitInputPixels: MAX_INDEXED_IMAGE_PIXELS,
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
