// The visual search model, run apart from the web server. Flare starts this
// process when it has something to embed and stops it after a few idle
// minutes, so the model's memory goes back to the system in between.
//
// Messages in: { id, kind: 'text', text } or { id, kind: 'image', frames }
// where frames is an array of 224 × 224 RGB images, 3 bytes per pixel.
// Messages out: { id, result } (one Float32Array per text or frame, unit
// length) or { id, error }. The model directory is the first argument.
import { Tokenizer } from '@huggingface/tokenizers'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ort from 'onnxruntime-node'

const directory = process.argv[2]
const SIZE = 224
const MAX_TOKENS = 77
// CLIP's preprocessing, from the model's preprocessor_config.json.
const MEAN = [0.48145466, 0.4578275, 0.40821073]
const STD = [0.26862954, 0.26130258, 0.27577711]
// One thread for each model: indexing never takes more than a core from the
// requests the server is answering.
const OPTIONS = {
  intraOpNumThreads: 1,
  interOpNumThreads: 1,
  executionMode: 'sequential',
  graphOptimizationLevel: 'all',
}

// Each model loads once: requests that arrive while it loads share the load.
// A failed load is forgotten so the next request tries again.
const sessions = new Map()
let tokenizer

function session(name) {
  let loading = sessions.get(name)
  if (!loading) {
    loading = ort.InferenceSession.create(join(directory, name), OPTIONS)
    loading.catch(() => sessions.delete(name))
    sessions.set(name, loading)
  }
  return loading
}

function unit(values) {
  let sum = 0
  for (const value of values) sum += value * value
  const length = Math.sqrt(sum) || 1
  return Float32Array.from(values, (value) => value / length)
}

function rows(tensor) {
  const [count, width] = tensor.dims
  return Array.from({ length: count }, (_, row) =>
    unit(tensor.data.subarray(row * width, (row + 1) * width))
  )
}

async function embedText(query) {
  const text = await session('text_model_quantized.onnx')
  tokenizer ??= new Tokenizer(
    JSON.parse(readFileSync(join(directory, 'tokenizer.json'), 'utf8')),
    JSON.parse(readFileSync(join(directory, 'tokenizer_config.json'), 'utf8'))
  )
  let ids = tokenizer.encode(query).ids
  // Long queries keep their start and the end-of-text token.
  if (ids.length > MAX_TOKENS)
    ids = [...ids.slice(0, MAX_TOKENS - 1), ids.at(-1)]
  const input = new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), [
    1,
    ids.length,
  ])
  const { text_embeds } = await text.run({ input_ids: input })
  return rows(text_embeds)
}

async function embedFrames(frames) {
  const vision = await session('vision_model_quantized.onnx')
  const plane = SIZE * SIZE
  const pixels = new Float32Array(frames.length * 3 * plane)
  frames.forEach((frame, index) => {
    if (frame.length !== plane * 3) throw new Error('Frame has the wrong size')
    const start = index * 3 * plane
    for (let pixel = 0; pixel < plane; pixel++)
      for (let channel = 0; channel < 3; channel++)
        pixels[start + channel * plane + pixel] =
          (frame[pixel * 3 + channel] / 255 - MEAN[channel]) / STD[channel]
  })
  const input = new ort.Tensor('float32', pixels, [
    frames.length,
    3,
    SIZE,
    SIZE,
  ])
  const { image_embeds } = await vision.run({ pixel_values: input })
  return rows(image_embeds)
}

process.on('message', async (message) => {
  try {
    const vectors =
      message.kind === 'text'
        ? await embedText(String(message.text))
        : await embedFrames(
            message.frames.map((frame) => new Uint8Array(frame))
          )
    process.send({ id: message.id, result: vectors })
  } catch (error) {
    process.send({
      id: message.id,
      error: error instanceof Error ? error.message : String(error),
    })
  }
})

// The server going away closes the channel; nothing is left to answer.
process.on('disconnect', () => process.exit(0))
process.send({ ready: true })
