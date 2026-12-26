import {
  MAX_INDEXED_IMAGE_PIXELS,
  Unreadable,
  readStoredImage,
} from '@/lib/files/stored-image'
import { loggers } from '@/lib/logger'
import { childScriptPath } from '@/lib/runtime/child-scripts'
import { modelProcess } from '@/lib/runtime/model-process'

import { ocrModelDirectory } from './model'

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
 * Reads the text in a stored image. `onLines` hears how many lines were
 * found, before they are read. Throws `StorageUnavailable` when storage
 * doesn't answer, and an error saying why when the image can't be read.
 */
export async function recognizeStoredImage(
  path: string,
  onLines?: (lines: number) => void
): Promise<RecognizedText> {
  // The process decodes the image, so its pixels, 36 MB for a 12 megapixel
  // photo, never pass through the web server.
  const answer = await recognizer.request<
    RecognizedText | { unreadable: string }
  >(
    {
      source: await readStoredImage(path, 'OCR'),
      maxPixels: MAX_INDEXED_IMAGE_PIXELS,
    },
    (progress) => onLines?.((progress as { lines: number }).lines)
  )
  if ('unreadable' in answer) throw new Unreadable(answer.unreadable)
  return answer
}
