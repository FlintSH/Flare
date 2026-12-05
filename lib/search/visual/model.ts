import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { access, mkdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import { loggers } from '@/lib/logger'

const logger = loggers.visualSearch

/**
 * The model visual search runs: OpenAI's CLIP ViT-B/32 (MIT licence), as
 * 8-bit ONNX files published by Xenova on Hugging Face. Each file is pinned
 * to a revision and checked against its SHA-256 before it is used, so a
 * changed or damaged download is never loaded.
 */
export const VISUAL_MODEL = {
  /** Stored with every vector; vectors from another model are never compared. */
  id: 'clip-vit-b32-int8',
  name: 'CLIP ViT-B/32',
  repository: 'Xenova/clip-vit-base-patch32',
  revision: '6b7c523703ae26e39be4b03774966f8571c7f523',
  dimensions: 512,
  files: [
    {
      name: 'vision_model_quantized.onnx',
      remote: 'onnx/vision_model_quantized.onnx',
      bytes: 89_117_001,
      sha256:
        '583fd1110a514667812fee7d684952aaf82a99b959760c8d7dca7e0ab9839299',
    },
    {
      name: 'text_model_quantized.onnx',
      remote: 'onnx/text_model_quantized.onnx',
      bytes: 64_504_507,
      sha256:
        '73baab855d406190da9faa498cfedf65f15cf309f4cc7385b7b032e6d08e5c3a',
    },
    {
      name: 'tokenizer.json',
      remote: 'tokenizer.json',
      bytes: 2_224_119,
      sha256:
        'f7f3b7af117d467b58374797691a6438d3e6b9e9cef800dfd5dced7f697a90cd',
    },
    {
      name: 'tokenizer_config.json',
      remote: 'tokenizer_config.json',
      bytes: 775,
      sha256:
        '60ba2912bc6344c94bc16bbdec27fa1209409167b6f2fdf3cfe9e65462ea3967',
    },
  ],
} as const

export const VISUAL_MODEL_BYTES = VISUAL_MODEL.files.reduce(
  (sum, file) => sum + file.bytes,
  0
)

/** A directory that already holds the model's files. Nothing is downloaded. */
export const MODEL_DIRECTORY_ENV = 'FLARE_VISUAL_SEARCH_MODEL_DIR'

/**
 * Where the model is kept: `FLARE_VISUAL_SEARCH_MODEL_DIR`, or a folder in
 * `uploads`, which Docker installations already keep on a volume, so the
 * download survives updates.
 */
export function modelDirectory() {
  const configured = process.env[MODEL_DIRECTORY_ENV]?.trim()
  if (configured) return { path: configured, provided: true }
  return {
    path: join(
      /* turbopackIgnore: true */ process.cwd(),
      'uploads',
      '.models',
      VISUAL_MODEL.id
    ),
    provided: false,
  }
}

async function exists(path: string) {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

/** Whether every model file is in place. A file is only there once checked. */
export async function modelPresent(directory = modelDirectory().path) {
  for (const file of VISUAL_MODEL.files)
    if (!(await exists(join(directory, file.name)))) return false
  return true
}

export type ModelState =
  | { status: 'ready' }
  | { status: 'missing' }
  | { status: 'downloading'; receivedBytes: number; totalBytes: number }
  | { status: 'failed'; error: string; failedAt: number }

type DownloadState = {
  running: Promise<void> | null
  receivedBytes: number
  failure: { error: string; failedAt: number } | null
}

const stateKey = Symbol.for('flare.search.visualModel')
const processState = globalThis as typeof globalThis & {
  [stateKey]?: DownloadState
}
const download: DownloadState = (processState[stateKey] ??= {
  running: null,
  receivedBytes: 0,
  failure: null,
})

/** A failed download isn't started again by the worker until this has passed. */
const RETRY_AFTER_MS = 15 * 60 * 1000

export async function modelState(): Promise<ModelState> {
  if (download.running)
    return {
      status: 'downloading',
      receivedBytes: download.receivedBytes,
      totalBytes: VISUAL_MODEL_BYTES,
    }
  if (await modelPresent()) return { status: 'ready' }
  if (download.failure) return { status: 'failed', ...download.failure }
  return { status: 'missing' }
}

function fileUrl(remote: string) {
  return `https://huggingface.co/${VISUAL_MODEL.repository}/resolve/${VISUAL_MODEL.revision}/${remote}`
}

async function fetchFile(
  directory: string,
  file: (typeof VISUAL_MODEL.files)[number]
) {
  const target = join(directory, file.name)
  if (await exists(target)) {
    download.receivedBytes += file.bytes
    return
  }
  // Replicas sharing the directory each write their own partial file.
  const partial = `${target}.${process.pid}.partial`
  const response = await fetch(fileUrl(file.remote), {
    redirect: 'follow',
    signal: AbortSignal.timeout(30 * 60 * 1000),
  })
  if (!response.ok || !response.body)
    throw new Error(`${file.name}: download answered ${response.status}`)
  const hash = createHash('sha256')
  let size = 0
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      size += chunk.length
      if (size > file.bytes) {
        done(new Error(`${file.name}: larger than expected`))
        return
      }
      download.receivedBytes += chunk.length
      hash.update(chunk)
      done(null, chunk)
    },
  })
  try {
    await pipeline(
      Readable.fromWeb(response.body as import('stream/web').ReadableStream),
      counter,
      createWriteStream(partial)
    )
    const digest = hash.digest('hex')
    if (size !== file.bytes || digest !== file.sha256)
      throw new Error(`${file.name}: checksum does not match`)
    await rename(partial, target)
  } catch (error) {
    await rm(partial, { force: true })
    throw error
  }
}

/**
 * Downloads the model when it isn't there yet. Concurrent callers share one
 * download. Resolves once every file is in place and checked; rejects when
 * the download fails, or when `FLARE_VISUAL_SEARCH_MODEL_DIR` names a
 * directory without the files.
 */
export function ensureModel(): Promise<void> {
  if (download.running) return download.running
  const run = (async () => {
    const { path, provided } = modelDirectory()
    if (await modelPresent(path)) return
    if (provided)
      throw new Error(
        `${MODEL_DIRECTORY_ENV} does not hold every visual search model file`
      )
    await mkdir(path, { recursive: true })
    download.receivedBytes = 0
    logger.info('Downloading the visual search model', {
      model: VISUAL_MODEL.name,
      bytes: VISUAL_MODEL_BYTES,
    })
    for (const file of VISUAL_MODEL.files) await fetchFile(path, file)
    logger.info('Visual search model is ready', { model: VISUAL_MODEL.name })
  })()
  download.running = run
    .then(() => {
      download.failure = null
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      download.failure = { error: message, failedAt: Date.now() }
      logger.warn('Visual search model is unavailable', { error: message })
      throw error
    })
    .finally(() => {
      download.running = null
    })
  return download.running
}

/** Whether the worker should try a download now, after any recent failure. */
export function downloadMayStart() {
  return (
    !download.failure || Date.now() - download.failure.failedAt > RETRY_AFTER_MS
  )
}
