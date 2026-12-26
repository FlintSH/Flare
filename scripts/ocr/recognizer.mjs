// The OCR model, run apart from the web server. Flare starts this process
// when it has an image to read and stops it after a few idle minutes, so the
// model's memory goes back to the system in between.
//
// Message in: { id, source, maxPixels }: an image file's bytes, and the most
// pixels it may have.
// Messages out: { id, progress: { lines } } once the lines are found, then
// { id, result: { text, confidence, lines } }, { id, result: { unreadable } }
// when the bytes can't be decoded, or { id, error }.
// The model directory is the first argument.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ort from 'onnxruntime-node'
import sharp from 'sharp'

import { memoryLimit } from './memory.mjs'
import {
  arrangeLines,
  boxesFromMap,
  cropLine,
  decodeLine,
  detectionInput,
  detectionSize,
  lineShape,
  parseCharacters,
  recognitionBatch,
  recognitionGroups,
  scaleBoxes,
} from './pipeline.mjs'

const directory = process.argv[2]
/**
 * The longest side an image is read at. Larger photos are scaled down;
 * text that would be too small at this size is rarely meant to be read.
 */
const READ_SIDE = 4096
/** Lines read with less confidence than this are left out as noise. */
const MIN_SCORE = 0.5
/**
 * With less than 700 MB for everything, reading an image as below would need
 * more than is left, and the system would end this process. It then takes
 * less at a time, which finds a little less text.
 */
const SMALL = memoryLimit() < 700 * 1024 ** 2
/** Pixels the detector looks at then: its memory grows with the area. */
const SMALL_DETECTION = 1280 * 960
/** Lines the recognizer reads at once. */
const BATCH = SMALL ? 2 : 8
// One thread for each model: reading never takes more than a core from the
// requests the server is answering. Without the memory arena, what one large
// image needs goes back to the system once it is read; with it, the process
// kept over 2 GB until it stopped.
const OPTIONS = {
  intraOpNumThreads: 1,
  interOpNumThreads: 1,
  executionMode: 'sequential',
  graphOptimizationLevel: 'all',
  enableCpuMemArena: false,
  enableMemPattern: false,
}

// Each model loads once: requests that arrive while it loads share the load.
// A failed load is forgotten so the next request tries again.
const sessions = new Map()
let characters

function session(name) {
  let loading = sessions.get(name)
  if (!loading) {
    loading = ort.InferenceSession.create(join(directory, name), OPTIONS)
    loading.catch(() => sessions.delete(name))
    sessions.set(name, loading)
  }
  return loading
}

// Every image arrives as a new buffer, so the cache never answers a request.
sharp.cache(false)

/**
 * The image as the model reads it: turned upright, transparency on white,
 * at most `READ_SIDE` on its long side, as RGB pixels, 3 bytes a pixel; and
 * the same at the detector's size. Null when the bytes can't be decoded.
 */
async function decode(source, maxPixels) {
  const decoded = await sharp(source, {
    limitInputPixels: maxPixels,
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
    .catch(() => null)
  if (!decoded) return null
  const { data, info } = decoded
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

async function read(id, image, detection) {
  if (SMALL) detection = await shrink(detection)
  release()
  const detector = await session('detection.onnx')
  const recognizer = await session('recognition.onnx')
  characters ??= parseCharacters(
    readFileSync(join(directory, 'recognition.yml'), 'utf8')
  )
  const pixels = image.data
  const input = new ort.Tensor(
    'float32',
    detectionInput(detection.data, detection.width, detection.height),
    [1, 3, detection.height, detection.width]
  )
  const found = await detector.run({ [detector.inputNames[0]]: input })
  const map = found[detector.outputNames[0]].data
  const boxes = scaleBoxes(
    boxesFromMap(map, detection.width, detection.height),
    detection,
    image
  )
  // Counted as the text will be laid out, so the number matches the one
  // Settings shows once the image is read.
  const rows = boxes.length
    ? arrangeLines(boxes.map((box) => ({ text: '.', quad: box.quad }))).split(
        '\n'
      ).length
    : 0
  process.send({ id, progress: { lines: rows } })

  // Lines of similar width are read together, so little is padding. Each
  // batch's lines are cut out only when it is read, so a page of small print
  // never holds every line in memory at once.
  const lines = boxes
    .map((box) => ({ quad: box.quad, width: lineShape(box.quad).width }))
    .sort((a, b) => a.width - b.width)
  const pieces = []
  for (const similar of recognitionGroups(lines, BATCH)) {
    // Frees the last batch's answer, up to 24 MB, before the next one. Node,
    // which the tests run on, has no Bun.
    globalThis.Bun?.gc(true)
    const group = similar.map((line) => ({
      quad: line.quad,
      ...cropLine(pixels, image.width, image.height, line.quad),
    }))
    const batch = recognitionBatch(group)
    release()
    const answer = await recognizer.run({
      [recognizer.inputNames[0]]: new ort.Tensor(
        'float32',
        batch.data,
        batch.dims
      ),
    })
    const output = answer[recognizer.outputNames[0]]
    const [, steps, classes] = output.dims
    group.forEach((line, row) => {
      const decoded = decodeLine(output.data, steps, classes, characters, row)
      if (decoded.text && decoded.score >= MIN_SCORE)
        pieces.push({ ...decoded, quad: line.quad })
    })
  }

  release()

  // Confidence as Tesseract gave it, 0 to 100: the mean over characters.
  const characterCount = pieces.reduce(
    (sum, piece) => sum + piece.text.length,
    0
  )
  const confidence = characterCount
    ? (pieces.reduce((sum, piece) => sum + piece.score * piece.text.length, 0) /
        characterCount) *
      100
    : 0
  const text = arrangeLines(pieces)
  return { text, confidence, lines: text ? text.split('\n').length : 0 }
}

/** Frees finished buffers now rather than some images later. */
function release() {
  // Node, which the tests run on, has no Bun.
  if (SMALL) globalThis.Bun?.gc(true)
}

/** The detector's image, scaled down to `SMALL_DETECTION`. */
async function shrink(detection) {
  const { data, width, height } = detection
  const scale = Math.sqrt(SMALL_DETECTION / (width * height))
  if (scale >= 1) return detection
  const { default: sharp } = await import('sharp')
  const round = (value) => Math.max(32, Math.round((value * scale) / 32) * 32)
  const size = { width: round(width), height: round(height) }
  return {
    data: await sharp(data, { raw: { width, height, channels: 3 } })
      .resize(size.width, size.height, { fit: 'fill' })
      .raw()
      .toBuffer(),
    ...size,
  }
}

// One image at a time, in the order asked, whoever asks: two at once would
// double the memory a reading takes.
let turn = Promise.resolve()
process.on('message', (message) => {
  turn = turn
    .then(async () => {
      try {
        const { id, source, maxPixels } = message
        const decoded = await decode(source, maxPixels)
        // Frees the last image's pixels before this one needs its own. Node,
        // which the tests run on, has no Bun.
        globalThis.Bun?.gc(true)
        const result = decoded
          ? await read(id, decoded.image, decoded.detection)
          : { unreadable: 'The image could not be decoded' }
        process.send({ id, result })
      } catch (error) {
        process.send({
          id: message.id,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    })
    // A message that couldn't be sent mustn't stop the ones after it.
    .catch(() => {})
})

// The server going away closes the channel; nothing is left to answer.
process.on('disconnect', () => process.exit(0))
process.send({ ready: true })
