import {
  MAX_INDEXED_IMAGE_PIXELS,
  readStoredImage,
} from '@/lib/files/stored-image'
import { videoStills } from '@/lib/files/video-poster'
import { loggers } from '@/lib/logger'
import { childScriptPath } from '@/lib/runtime/child-scripts'
import { AnsweredError, modelProcess } from '@/lib/runtime/model-process'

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
 * Decodes images apart from the web server: a file of a few kilobytes can take
 * 2 GB, and when memory runs out this process ends, not Flare. Thumbnails have
 * one of their own, so they go on meanwhile.
 */
const decoder = modelProcess({
  name: 'Visual search image decoder',
  script: () => childScriptPath('lib/files/thumbnail-worker.mjs'),
  args: () => [],
  env: { MALLOC_ARENA_MAX: '2' },
  idleMs: 15_000,
  requestMs: 60_000,
  logger: loggers.visualSearch,
})

/**
 * The decoding process ended or took too long, maybe over an earlier image, so
 * the file is tried again later rather than recorded as unreadable.
 */
export class DecoderLost extends Error {
  constructor(cause: unknown) {
    super('The process decoding the image stopped before it finished', {
      cause,
    })
  }
}

/**
 * An image as the model sees it. Throws, saying why, when it can't be read;
 * the reason is shown in Settings.
 */
async function imageFrame(path: string): Promise<Buffer> {
  const source = await readStoredImage(path, 'visual search')
  const pixels = await decoder
    .request<Buffer>({
      source,
      square: FRAME_SIZE,
      maxPixels: MAX_INDEXED_IMAGE_PIXELS,
    })
    .catch((error: unknown) => {
      if (error instanceof AnsweredError) return null
      throw new DecoderLost(error)
    })
  if (pixels?.length !== FRAME_SIZE * FRAME_SIZE * 3)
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
