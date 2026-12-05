import { loggers } from '@/lib/logger'
import { type ModelFile, modelStore } from '@/lib/models/store'

export type { ModelState } from '@/lib/models/store'

const REPOSITORY = 'Xenova/clip-vit-base-patch32'
const REVISION = '6b7c523703ae26e39be4b03774966f8571c7f523'

/**
 * The model visual search runs: OpenAI's CLIP ViT-B/32 (MIT licence), as
 * 8-bit ONNX files published by Xenova on Hugging Face, pinned to a
 * revision and checked against their SHA-256.
 */
export const VISUAL_MODEL = {
  /** Stored with every vector; vectors from another model are never compared. */
  id: 'clip-vit-b32-int8',
  name: 'CLIP ViT-B/32',
  repository: REPOSITORY,
  revision: REVISION,
  dimensions: 512,
  files: (
    [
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
    ] as const
  ).map((file): ModelFile => ({
    ...file,
    repository: REPOSITORY,
    revision: REVISION,
  })),
}

/** A directory that already holds the model's files. Nothing is downloaded. */
export const MODEL_DIRECTORY_ENV = 'FLARE_VISUAL_SEARCH_MODEL_DIR'

const store = modelStore(
  {
    id: VISUAL_MODEL.id,
    name: VISUAL_MODEL.name,
    purpose: 'visual search',
    directoryEnv: MODEL_DIRECTORY_ENV,
    files: VISUAL_MODEL.files,
  },
  loggers.visualSearch
)

export const VISUAL_MODEL_BYTES = store.totalBytes

/**
 * Where the model is kept: `FLARE_VISUAL_SEARCH_MODEL_DIR`, or
 * `uploads/.models/clip-vit-b32-int8`.
 */
export const modelDirectory = store.directory
/** Whether every model file is in place. */
export const modelPresent = store.present
export const modelState = store.state
/** Downloads the model when it isn't there yet; concurrent callers share it. */
export const ensureModel = store.ensure
/** Whether the worker should try a download now, after any recent failure. */
export const downloadMayStart = store.mayStart
