// The OCR model, run apart from the web server. Flare starts this process
// when it has an image to read and stops it after a few idle minutes, so the
// model's memory goes back to the system in between.
//
// Message in: { id, image, detection } where each is { data, width, height }
// of RGB pixels, 3 bytes a pixel: the image as it is read, and the same
// image at the size the detector looks at.
// Messages out: { id, progress: { lines } } once the lines are found, then
// { id, result: { text, confidence, lines } } or { id, error }.
// The model directory is the first argument.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ort from 'onnxruntime-node'

import {
  arrangeLines,
  boxesFromMap,
  cropLine,
  decodeLine,
  detectionInput,
  lineShape,
  parseCharacters,
  recognitionBatch,
  recognitionGroups,
  scaleBoxes,
} from './pipeline.mjs'

const directory = process.argv[2]
/** Lines read with less confidence than this are left out as noise. */
const MIN_SCORE = 0.5
/** Lines the recognizer reads at once. */
const BATCH = 8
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

async function read(id, image, detection) {
  const detector = await session('detection.onnx')
  const recognizer = await session('recognition.onnx')
  characters ??= parseCharacters(
    readFileSync(join(directory, 'recognition.yml'), 'utf8')
  )
  const pixels = new Uint8Array(image.data)
  const input = new ort.Tensor(
    'float32',
    detectionInput(
      new Uint8Array(detection.data),
      detection.width,
      detection.height
    ),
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

// One image at a time, in the order asked, whoever asks: two at once would
// double the memory a reading takes.
let turn = Promise.resolve()
process.on('message', (message) => {
  turn = turn
    .then(async () => {
      try {
        const result = await read(message.id, message.image, message.detection)
        process.send({ id: message.id, result })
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
