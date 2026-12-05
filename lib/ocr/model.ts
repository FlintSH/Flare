import { loggers } from '@/lib/logger'
import { modelStore } from '@/lib/models/store'

export type { ModelState } from '@/lib/models/store'

const DETECTION = {
  repository: 'PaddlePaddle/PP-OCRv6_small_det_onnx',
  revision: '28fe5895c24fd108c19eb3e8479f4ab385fbfc62',
}
const RECOGNITION = {
  repository: 'PaddlePaddle/PP-OCRv6_small_rec_onnx',
  revision: 'b8f84f0b80c529de40b4fbb3544b84fa7233a513',
}

/**
 * The model OCR runs: Baidu's PP-OCRv6 small (Apache 2.0), as the ONNX files
 * PaddlePaddle publishes on Hugging Face. One network finds lines of text,
 * the other reads each line. Each file is pinned to a revision and checked
 * against its SHA-256 before it is used.
 */
export const OCR_MODEL = {
  /** Stored with every text it reads, so older text can be read again. */
  id: 'pp-ocrv6-small',
  name: 'PP-OCRv6',
  files: [
    {
      name: 'detection.onnx',
      ...DETECTION,
      remote: 'inference.onnx',
      bytes: 9_880_512,
      sha256:
        'd73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e',
    },
    {
      name: 'recognition.onnx',
      ...RECOGNITION,
      remote: 'inference.onnx',
      bytes: 21_159_378,
      sha256:
        '5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634',
    },
    // The recognizer's settings, which list the characters it reads.
    {
      name: 'recognition.yml',
      ...RECOGNITION,
      remote: 'inference.yml',
      bytes: 150_579,
      sha256:
        'ab078671bb49f06228eadccd34f1bb501e157f7a047095ffb943ba81512c77d1',
    },
  ],
} as const

/** A directory that already holds the model's files. Nothing is downloaded. */
export const OCR_MODEL_DIRECTORY_ENV = 'FLARE_OCR_MODEL_DIR'

const store = modelStore(
  {
    id: OCR_MODEL.id,
    name: OCR_MODEL.name,
    purpose: 'OCR',
    directoryEnv: OCR_MODEL_DIRECTORY_ENV,
    files: OCR_MODEL.files,
  },
  loggers.ocr
)

export const OCR_MODEL_BYTES = store.totalBytes

/** Where the model is kept: `FLARE_OCR_MODEL_DIR`, or `uploads/.models/pp-ocrv6-small`. */
export const ocrModelDirectory = store.directory
export const ocrModelState = store.state
/** Downloads the model when it isn't there yet; concurrent callers share it. */
export const ensureOcrModel = store.ensure
/** Whether a worker should try a download now, after any recent failure. */
export const ocrDownloadMayStart = store.mayStart

/**
 * Whether reading can go ahead: the model is there, downloading, or may be
 * downloaded now. After a failed download it waits out the retry delay, so
 * a server that can't reach Hugging Face doesn't try again on every image.
 */
export async function ocrModelUsable() {
  const { status } = await store.state()
  return status === 'ready' || status === 'downloading' || store.mayStart()
}
