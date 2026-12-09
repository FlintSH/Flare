// Writes lib/search/visual/centers.json: the average text and the average
// image as the visual search model places them. Search measures likeness
// from these two points instead of from zero, which keeps images that sit
// close to every query, like busy photos and screenshots, from matching
// searches they have nothing to do with.
//
// Usage: node scripts/visual-search/centers.mjs <model directory> <image directory>
//
// The model directory is the one Flare downloads (uploads/.models/<model id>).
// The shipped centers came from 500 photos of the COCO 2017 validation set
// that were not used to choose the match floors. Run this again only when
// the model changes.
import { fork } from 'node:child_process'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

// Words and phrases that describe nothing in particular, or everyday things
// people photograph. Their average is the text center.
const TEXTS = JSON.parse(
  readFileSync(new URL('./center-texts.json', import.meta.url), 'utf8')
)
const SIZE = 224
const BATCH = 16

const [models, images] = process.argv.slice(2)
if (!models || !images) {
  console.error(
    'Usage: node scripts/visual-search/centers.mjs <model directory> <image directory>'
  )
  process.exit(1)
}

const child = fork(
  fileURLToPath(new URL('./embedder.mjs', import.meta.url)),
  [models],
  {
    serialization: 'advanced',
  }
)
let next = 0
const waiting = new Map()
child.on('message', (message) => {
  if (message.ready) return
  const [resolve, reject] = waiting.get(message.id)
  waiting.delete(message.id)
  if (message.error) reject(new Error(message.error))
  else resolve(message.result)
})
const ask = (request) =>
  new Promise((resolve, reject) => {
    const id = ++next
    waiting.set(id, [resolve, reject])
    child.send({ id, ...request })
  })

// As lib/search/visual/frames.ts prepares an image.
const frame = (path) =>
  sharp(readFileSync(path), { animated: false })
    .rotate()
    .flatten({ background: '#ffffff' })
    .resize(SIZE, SIZE, { fit: 'cover', kernel: 'cubic' })
    .removeAlpha()
    .toColourspace('srgb')
    .raw()
    .toBuffer()

function average(vectors) {
  const sum = new Float64Array(vectors[0].length)
  for (const vector of vectors)
    vector.forEach((value, index) => (sum[index] += value))
  return Array.from(sum, (value) => Number((value / vectors.length).toFixed(5)))
}

const texts = []
for (const text of TEXTS) texts.push(...(await ask({ kind: 'text', text })))
const files = readdirSync(images)
  .filter((name) => /\.(jpe?g|png|webp)$/i.test(name))
  .sort()
const pictures = []
for (let start = 0; start < files.length; start += BATCH) {
  const batch = files.slice(start, start + BATCH)
  const frames = await Promise.all(
    batch.map((name) => frame(join(images, name)))
  )
  pictures.push(...(await ask({ kind: 'image', frames })))
}
child.disconnect()

const out = fileURLToPath(
  new URL('../../lib/search/visual/centers.json', import.meta.url)
)
writeFileSync(
  out,
  JSON.stringify({
    model: basename(models),
    images: pictures.length,
    text: average(texts),
    image: average(pictures),
  }) + '\n'
)
console.log(
  `Wrote ${out} from ${texts.length} texts and ${pictures.length} images`
)
