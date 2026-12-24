import {
  MAX_INDEXED_IMAGE_PIXELS,
  Unreadable,
  readStoredImage,
} from '@/lib/files/stored-image'
import { loadSharp } from '@/lib/files/thumbnail'
import { loggers } from '@/lib/logger'
import { childScriptPath } from '@/lib/runtime/child-scripts'
import { modelProcess } from '@/lib/runtime/model-process'

import { ocrModelDirectory } from './model'

/**
 * The longest side an image is read at. Larger photos are scaled down;
 * text that would be too small at this size is rarely meant to be read.
 */
const READ_SIDE = 4096
/**
 * The longest side the detector looks at. Finding lines needs less detail
 * than reading them, and the detector's time and memory grow with the area:
 * a 4032 px photo peaks near 1 GB at this size.
 */
const DETECTION_SIDE = 1920

const recognizer = modelProcess({
  name: 'OCR',
  script: () => childScriptPath('scripts/ocr/recognizer.mjs'),
  args: () => [ocrModelDirectory().path],
  // Stops after an idle minute, returning its memory. Starting it again costs
  // about half a second, and uploads don't wait for their text.
  idleMs: 60 * 1000,
  // A page of small print can take tens of seconds on a slow core.
  requestMs: 2 * 60 * 1000,
  logger: loggers.ocr,
})

export interface RecognizedText {
  text: string
  /** 0 to 100, the mean over the characters read; 0 when there were none. */
  confidence: number
  /** Lines of text read. */
  lines: number
}

/**
 * The size the detector sees: the image's own size, cut down so its long
 * side is at most `DETECTION_SIDE` and up, as far as that allows, so its
 * short side is at least 64, then rounded to multiples of 32, at least 32,
 * which the network needs.
 */
export function detectionSize(width: number, height: number) {
  const long = Math.max(width, height)
  const short = Math.min(width, height)
  let scale = Math.min(1, DETECTION_SIDE / long)
  // Thin images are enlarged so the detector sees some height, but never
  // past the long-side cap: a 4096 by 1 strip would otherwise become
  // 262144 by 64.
  if (short * scale < 64) scale = Math.min(64 / short, DETECTION_SIDE / long)
  const round = (value: number) =>
    Math.max(32, Math.round((value * scale) / 32) * 32)
  return { width: round(width), height: round(height) }
}

/**
 * The image as the model reads it: turned upright, transparency on white,
 * at most `READ_SIDE` on its long side, as RGB pixels; and the same at the
 * detector's size.
 */
async function decode(source: Buffer) {
  const sharp = await loadSharp()
  const { data, info } = await sharp(source, {
    limitInputPixels: MAX_INDEXED_IMAGE_PIXELS,
    // A GIF's first frame.
    animated: false,
  })
    .rotate()
    .flatten({ background: '#ffffff' })
    .resize(READ_SIDE, READ_SIDE, { fit: 'inside', withoutEnlargement: true })
    .removeAlpha()
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true })
    .catch(() => {
      throw new Unreadable('The image could not be decoded')
    })
  const size = detectionSize(info.width, info.height)
  const detection = await sharp(data, {
    raw: { width: info.width, height: info.height, channels: 3 },
  })
    .resize(size.width, size.height, { fit: 'fill' })
    .raw()
    .toBuffer()
  return {
    image: { data, width: info.width, height: info.height },
    detection: { data: detection, ...size },
  }
}

/**
 * Reads the text in a stored image. `onLines` hears how many lines were
 * found, before they are read. Throws `StorageUnavailable` when storage
 * doesn't answer, and an error saying why when the image can't be read.
 */
export async function recognizeStoredImage(
  path: string,
  onLines?: (lines: number) => void
): Promise<RecognizedText> {
  const pixels = await decode(await readStoredImage(path, 'OCR'))
  return recognizer.request<RecognizedText>(
    { image: pixels.image, detection: pixels.detection },
    (progress) => onLines?.((progress as { lines: number }).lines)
  )
}
