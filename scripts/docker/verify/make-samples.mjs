// Makes the files scripts/docker/verify.mjs sends to Flare: small pictures,
// two-second videos and four toy models. They are committed, so this only
// runs again to change them. It needs sharp from the repository's
// node_modules and an ffmpeg with encoders (libx264, libx265, libvpx-vp9 and
// libsvtav1), which the image's own ffmpeg doesn't have:
//
//   FFMPEG=/path/to/ffmpeg bun scripts/docker/verify/make-samples.mjs
import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { format } from 'prettier'
import sharp from 'sharp'

import { COLOURS, QUADRANTS, WORD } from './scene.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const ffmpeg = process.env.FFMPEG ?? 'ffmpeg'

function save(path, bytes) {
  const file = join(here, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, bytes)
  console.log(`${path}: ${statSync(file).size} bytes`)
}

/** JSON as the repository's format check wants it. */
const saveJson = async (path, value) =>
  save(path, await format(JSON.stringify(value), { parser: 'json' }))

/** RGB pixels, each the colour `at(x, y)` names. */
function paint(width, height, at) {
  const pixels = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      pixels.set(COLOURS[at(x, y)], (y * width + x) * 3)
  return pixels
}

/** A different colour in each corner, so a turned or mirrored copy shows. */
const quadrants = (width, height) =>
  paint(
    width,
    height,
    (x, y) => QUADRANTS[(y * 2 >= height ? 2 : 0) + (x * 2 >= width ? 1 : 0)]
  )

const raw = (pixels, width, height) =>
  sharp(pixels, { raw: { width, height, channels: 3 } })

async function pictures() {
  const scene = () => raw(quadrants(640, 480), 640, 480)
  save('samples/scene.png', await scene().png({ palette: true }).toBuffer())
  save('samples/scene.webp', await scene().webp({ quality: 60 }).toBuffer())
  save('samples/scene.avif', await scene().avif({ quality: 50 }).toBuffer())
  // As a phone held upright saves it: the pixels lie on their side, and the
  // file says how to turn them.
  const turned = await scene().rotate(-90).raw().toBuffer()
  save(
    'samples/turned.jpg',
    await raw(turned, 480, 640)
      .withMetadata({ orientation: 6 })
      .jpeg({ quality: 60 })
      .toBuffer()
  )
  const moving = Buffer.concat([
    quadrants(320, 240),
    paint(320, 240, () => 'white'),
  ])
  save(
    'samples/moving.gif',
    await sharp(moving, {
      raw: { width: 320, height: 480, channels: 3, pageHeight: 240 },
    })
      .gif({ delay: [500, 500] })
      .toBuffer()
  )
  save(
    'samples/words.svg',
    `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="80" viewBox="0 0 320 80">
  <rect width="320" height="80" fill="#fff" />
  <text x="16" y="52" font-family="sans-serif" font-size="28" fill="#1e1e1e">Words in a drawing</text>
</svg>
`
  )
  // Blocks in place of letters, on white: the toy reader below reads each
  // colour as one letter.
  const letters = Object.keys(WORD)
  const block = 60
  const gap = 30
  const left = (640 - letters.length * block - (letters.length - 1) * gap) / 2
  save(
    'samples/blocks.png',
    await raw(
      paint(640, 160, (x, y) => {
        const at = Math.floor((x - left) / (block + gap))
        return y >= 50 &&
          y < 110 &&
          x >= left &&
          at < letters.length &&
          (x - left) % (block + gap) < block
          ? WORD[letters[at]]
          : 'white'
      }),
      640,
      160
    )
      .png({ palette: true })
      .toBuffer()
  )
  save(
    'samples/plain.png',
    await raw(
      paint(320, 240, () => 'yellow'),
      320,
      240
    )
      .png({ palette: true })
      .toBuffer()
  )
}

/**
 * Two seconds at 5 frames a second: black at first, then the scene, so a
 * frame taken from the wrong moment shows too. With a sound track, as nearly
 * every video has one. `turned` stores the pictures on their side with a note
 * to turn them, as a phone held upright does.
 */
async function video(name, { width, height, turned = false }, options) {
  const file = join(here, 'samples', name)
  const scene = turned
    ? await raw(quadrants(width, height), width, height)
        .rotate(-90)
        .raw()
        .toBuffer()
    : quadrants(width, height)
  const size = turned ? `${height}x${width}` : `${width}x${height}`
  const frames = Array.from({ length: 10 }, (_, at) =>
    at < 3 ? Buffer.alloc(scene.length) : scene
  )
  const run = (args, input) => {
    const { status, stderr } = spawnSync(
      ffmpeg,
      ['-y', '-hide_banner', '-loglevel', 'error', ...args],
      { input }
    )
    if (status !== 0) throw new Error(`${name}: ${stderr}`)
  }
  const encoded = turned ? join(tmpdir(), name) : file
  run(
    [
      ...['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', size],
      ...['-r', '5', '-i', 'pipe:0'],
      ...['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-shortest'],
      ...['-vf', 'scale=out_color_matrix=bt709:out_range=tv'],
      ...['-colorspace', 'bt709', '-color_primaries', 'bt709'],
      ...['-color_trc', 'bt709', '-map_metadata', '-1', '-fflags', '+bitexact'],
      ...['-g', '50', ...options, encoded],
    ],
    Buffer.concat(frames)
  )
  if (turned) {
    run([
      ...['-display_rotation:v:0', '-90', '-i', encoded],
      ...['-c', 'copy', '-tag:v', 'hvc1', '-fflags', '+bitexact', file],
    ])
    rmSync(encoded)
  }
  console.log(`samples/${name}: ${statSync(file).size} bytes`)
}

async function videos() {
  const wide = { width: 640, height: 360 }
  const mp4 = ['-movflags', '+faststart', '-c:a', 'aac', '-b:a', '24k']
  const opus = ['-c:a', 'libopus', '-b:a', '16k']
  await video('h264.mp4', wide, [
    ...['-c:v', 'libx264', '-preset', 'veryslow', '-crf', '30'],
    ...['-pix_fmt', 'yuv420p', ...mp4],
  ])
  // What an iPhone held upright records.
  await video('hevc-turned.mov', { width: 360, height: 640, turned: true }, [
    ...['-c:v', 'libx265', '-preset', 'veryslow', '-crf', '30'],
    ...['-x265-params', 'log-level=error:info=0', '-pix_fmt', 'yuv420p10le'],
    ...['-tag:v', 'hvc1', ...mp4],
  ])
  await video('vp9.webm', wide, [
    ...['-c:v', 'libvpx-vp9', '-crf', '40', '-b:v', '0'],
    ...['-pix_fmt', 'yuv420p', ...opus],
  ])
  await video('av1.mp4', wide, [
    ...['-c:v', 'libsvtav1', '-preset', '3', '-crf', '45'],
    ...['-pix_fmt', 'yuv420p10le', ...mp4],
  ])
}

// The part of ONNX's file format the toy models need, written by hand: a
// model is a protobuf message (onnx/onnx.proto).
const varint = (value) => {
  const bytes = []
  let rest = BigInt.asUintN(64, BigInt(value))
  do {
    bytes.push(Number(rest & 127n) | (rest > 127n ? 128 : 0))
    rest >>= 7n
  } while (rest)
  return Buffer.from(bytes)
}
const number = (field, value) =>
  Buffer.concat([varint(field << 3), varint(value)])
const bytes = (field, value) => {
  const data = Buffer.from(value)
  return Buffer.concat([varint((field << 3) | 2), varint(data.length), data])
}
const message = (field, ...parts) => bytes(field, Buffer.concat(parts))
const float = (field, value) => {
  const data = Buffer.alloc(4)
  data.writeFloatLE(value)
  return Buffer.concat([varint((field << 3) | 5), data])
}

const FLOAT = 1
const UINT8 = 2
const INT8 = 3
const INT64 = 7
const ARRAYS = {
  [FLOAT]: Float32Array,
  [UINT8]: Uint8Array,
  [INT8]: Int8Array,
  [INT64]: BigInt64Array,
}

/** A constant the graph's operators use. */
const weights = (name, type, dims, values) => {
  const data =
    type === INT64
      ? BigInt64Array.from(values, BigInt)
      : ARRAYS[type].from(values)
  return message(
    5,
    ...dims.map((dim) => number(1, dim)),
    number(2, type),
    bytes(8, name),
    bytes(9, Buffer.from(data.buffer))
  )
}

const attribute = (name, value) => {
  if (Array.isArray(value))
    return message(
      5,
      bytes(1, name),
      ...value.map((item) => number(8, item)),
      number(20, 7)
    )
  return Number.isInteger(value)
    ? message(5, bytes(1, name), number(3, value), number(20, 2))
    : message(5, bytes(1, name), float(2, value), number(20, 1))
}

const node = (type, inputs, outputs, attributes = {}) =>
  message(
    1,
    ...inputs.map((input) => bytes(1, input)),
    ...outputs.map((output) => bytes(2, output)),
    bytes(3, outputs[0]),
    bytes(4, type),
    ...Object.entries(attributes).map(([name, value]) => attribute(name, value))
  )

/** An input or output; a name in `dims` stands for a size that varies. */
const value = (field, name, type, dims) =>
  message(
    field,
    bytes(1, name),
    message(
      2,
      message(
        1,
        number(1, type),
        message(
          2,
          ...dims.map((dim) =>
            message(1, typeof dim === 'string' ? bytes(2, dim) : number(1, dim))
          )
        )
      )
    )
  )

const model = (opset, ...graph) =>
  Buffer.concat([
    number(1, 8),
    bytes(2, 'flare image check'),
    message(7, bytes(2, 'toy'), ...graph),
    message(8, bytes(1, ''), number(2, opset)),
  ])

/** 1 where a colour's channel is bright and -1 where it is dark, as RGB. */
const signs = (colour) =>
  COLOURS[colour].map((channel) => (channel > 127 ? 1 : -1))

/**
 * Text recognition: the detector marks everything that isn't white, and the
 * reader names each block of colour with its letter. They take and give what
 * PP-OCRv6 does, with operators PP-OCRv6 uses.
 */
function readingModels() {
  const channels = 16
  save(
    'models/ocr/detection.onnx',
    model(
      14,
      // White is 7.3 summed over the normalised channels, and every colour
      // here is under 4.
      node('Conv', ['x', 'ink.w', 'ink.b'], ['ink'], { kernel_shape: [1, 1] }),
      node('Relu', ['ink'], ['ink.relu']),
      node('Conv', ['ink.relu', 'sum.w', 'sum.b'], ['sum'], {
        kernel_shape: [1, 1],
      }),
      node('Sigmoid', ['sum'], ['near']),
      // Joins the blocks of one line into one box.
      node('MaxPool', ['near'], ['map'], {
        kernel_shape: [3, 41],
        pads: [1, 20, 1, 20],
        strides: [1, 1],
      }),
      bytes(2, 'detection'),
      weights(
        'ink.w',
        FLOAT,
        [channels, 3, 1, 1],
        Array(channels * 3).fill(-1)
      ),
      weights('ink.b', FLOAT, [channels], Array(channels).fill(5.5)),
      weights(
        'sum.w',
        FLOAT,
        [1, channels, 1, 1],
        Array(channels).fill(4 / channels)
      ),
      weights('sum.b', FLOAT, [1], [-4]),
      value(11, 'x', FLOAT, ['batch', 3, 'height', 'width']),
      value(12, 'map', FLOAT, ['batch', 1, 'height', 'width'])
    )
  )

  const letters = Object.keys(WORD)
  // Class 0 is "no letter here" and the last one is a space, as in PP-OCRv6.
  const classes = letters.length + 2
  const names = Object.values(WORD)
  save(
    'models/ocr/recognition.onnx',
    model(
      11,
      // The middle of the line, then the mean colour of every 8 columns.
      node('Slice', ['x', 'from', 'to', 'rows'], ['middle']),
      node('Conv', ['middle', 'mean.w'], ['mean'], {
        kernel_shape: [1, 8],
        strides: [1, 8],
      }),
      node('ReduceMean', ['mean'], ['columns'], { axes: [2], keepdims: 0 }),
      node('Transpose', ['columns'], ['steps'], { perm: [0, 2, 1] }),
      node('MatMul', ['steps', 'letters.w'], ['likeness']),
      node('Add', ['likeness', 'letters.b'], ['scores']),
      node('Softmax', ['scores'], ['probabilities'], { axis: 2 }),
      weights('from', INT64, [1], [20]),
      weights('to', INT64, [1], [28]),
      weights('rows', INT64, [1], [2]),
      weights(
        'mean.w',
        FLOAT,
        [3, 3, 1, 8],
        Array.from({ length: 72 }, (_, at) =>
          Math.floor(at / 24) === Math.floor((at % 24) / 8) ? 1 / 8 : 0
        )
      ),
      // The reader is given blue, green, red.
      weights(
        'letters.w',
        FLOAT,
        [3, classes],
        [2, 1, 0].flatMap((channel) => [
          0,
          ...names.map((colour) => 12 * signs(colour)[channel]),
          0,
        ])
      ),
      weights('letters.b', FLOAT, [classes], [0, ...names.map(() => -15), -15]),
      value(11, 'x', FLOAT, ['batch', 3, 48, 'width']),
      value(12, 'probabilities', FLOAT, ['batch', 'steps', classes])
    )
  )
  // Flare reads the list line by line and wants it indented just like this.
  save(
    'models/ocr/recognition.yml',
    `# The letters the toy reader knows, as PP-OCRv6 lists its own.
PostProcess:
  character_dict:
${letters.map((letter) => `  - ${letter}`).join('\n')}
`
  )
}

/**
 * Visual search: a picture of one colour and the word for that colour get the
 * same vector. In 8-bit numbers, as CLIP runs, with operators CLIP uses.
 */
async function searchModels() {
  const width = 512
  const names = QUADRANTS
  // One direction for each colour, and one for a picture that has no single
  // colour, so it isn't like any of the words.
  const rows = names.length + 1
  const directions = (zero) =>
    Array.from({ length: rows }, (_, row) =>
      Array.from({ length: width }, (_, at) =>
        at % rows === row && at < 160 ? zero + 100 : zero
      )
    ).flat()
  save(
    'models/visual/vision_model_quantized.onnx',
    model(
      11,
      node('DynamicQuantizeLinear', ['pixel_values'], ['q', 'q.s', 'q.z']),
      // How much each patch is like each colour.
      node('ConvInteger', ['q', 'patch.w', 'q.z', 'patch.z'], ['patch'], {
        kernel_shape: [4, 4],
        strides: [4, 4],
      }),
      node('Cast', ['patch'], ['patch.f'], { to: FLOAT }),
      node('Mul', ['patch.f', 'q.s'], ['patch.q']),
      node('ReduceMean', ['patch.q'], ['mean'], { axes: [2, 3], keepdims: 0 }),
      node('Mul', ['mean', 'sharp'], ['mean.s']),
      node('Add', ['mean.s', 'floor'], ['mean.f']),
      node('Sigmoid', ['mean.f'], ['likeness']),
      node('DynamicQuantizeLinear', ['likeness'], ['l', 'l.s', 'l.z']),
      node('MatMulInteger', ['l', 'out.w', 'l.z', 'out.z'], ['out']),
      node('Cast', ['out'], ['out.f'], { to: FLOAT }),
      node('Mul', ['out.f', 'l.s'], ['image_embeds']),
      weights(
        'patch.w',
        UINT8,
        [rows, 3, 4, 4],
        [
          ...names.flatMap((colour) =>
            signs(colour).flatMap((sign) => Array(16).fill(128 + sign))
          ),
          ...Array(48).fill(128),
        ]
      ),
      weights('patch.z', UINT8, [], [128]),
      weights('sharp', FLOAT, [], [4 / 16]),
      weights('floor', FLOAT, [1, rows], [...names.map(() => -10), -1]),
      weights('out.w', UINT8, [rows, width], directions(28)),
      weights('out.z', UINT8, [], [28]),
      value(11, 'pixel_values', FLOAT, ['batch', 3, 224, 224]),
      value(12, 'image_embeds', FLOAT, ['batch', width])
    )
  )

  const symbols = ['<|startoftext|>', '<|endoftext|>']
  const merges = []
  for (const name of names) {
    const parts = [...name]
    parts.push(`${parts.pop()}</w>`)
    symbols.push(...parts)
    let start = parts.shift()
    for (const part of parts) {
      merges.push(`${start} ${part}`)
      start += part
      symbols.push(start)
    }
  }
  const vocabulary = [...new Set(symbols)]
  save(
    'models/visual/text_model_quantized.onnx',
    model(
      14,
      node('Gather', ['words.w', 'input_ids'], ['words'], { axis: 0 }),
      node('DequantizeLinear', ['words', 'words.s', 'words.z'], ['words.f']),
      node('ReduceMean', ['words.f'], ['mean'], { axes: [1], keepdims: 0 }),
      node('DynamicQuantizeLinear', ['mean'], ['m', 'm.s', 'm.z']),
      node('MatMulInteger', ['m', 'out.w', 'm.z', 'out.z'], ['out']),
      node('Cast', ['out'], ['out.f'], { to: FLOAT }),
      node('Mul', ['out.f', 'm.s'], ['text_embeds']),
      weights(
        'words.w',
        INT8,
        [vocabulary.length, rows],
        vocabulary.flatMap((word) => [
          ...names.map((name) => (word === `${name}</w>` ? 100 : 0)),
          0,
        ])
      ),
      weights('words.s', FLOAT, [], [0.01]),
      weights('words.z', INT8, [], [0]),
      weights('out.w', INT8, [rows, width], directions(0)),
      weights('out.z', INT8, [], [0]),
      value(11, 'input_ids', INT64, ['batch', 'length']),
      value(12, 'text_embeds', FLOAT, ['batch', width])
    )
  )

  const special = (content, id) => ({
    id,
    content,
    single_word: false,
    lstrip: false,
    rstrip: false,
    normalized: false,
    special: true,
  })
  // CLIP's own tokenizer, with only the words above.
  const pattern =
    "<\\|startoftext\\|>|<\\|endoftext\\|>|'s|'t|'re|'ve|'m|'ll|'d|[\\p{L}]+|[\\p{N}]|[^\\s\\p{L}\\p{N}]+"
  const tokenizer = {
    version: '1.0',
    truncation: null,
    padding: null,
    added_tokens: symbols.slice(0, 2).map(special),
    normalizer: {
      type: 'Sequence',
      normalizers: [
        { type: 'NFC' },
        { type: 'Replace', pattern: { Regex: '\\s+' }, content: ' ' },
        { type: 'Lowercase' },
      ],
    },
    pre_tokenizer: {
      type: 'Sequence',
      pretokenizers: [
        {
          type: 'Split',
          pattern: { Regex: pattern },
          behavior: 'Removed',
          invert: true,
        },
        {
          type: 'ByteLevel',
          add_prefix_space: false,
          trim_offsets: true,
          use_regex: true,
        },
      ],
    },
    post_processor: {
      type: 'RobertaProcessing',
      sep: [symbols[1], 1],
      cls: [symbols[0], 0],
      trim_offsets: false,
      add_prefix_space: false,
    },
    decoder: {
      type: 'ByteLevel',
      add_prefix_space: true,
      trim_offsets: true,
      use_regex: true,
    },
    model: {
      type: 'BPE',
      dropout: null,
      unk_token: symbols[1],
      continuing_subword_prefix: '',
      end_of_word_suffix: '</w>',
      fuse_unk: false,
      byte_fallback: false,
      vocab: Object.fromEntries(vocabulary.map((word, id) => [word, id])),
      merges,
    },
  }
  await saveJson('models/visual/tokenizer.json', tokenizer)
  await saveJson('models/visual/tokenizer_config.json', {
    bos_token: symbols[0],
    eos_token: symbols[1],
    pad_token: symbols[1],
    unk_token: symbols[1],
    do_lower_case: true,
    model_max_length: 77,
    tokenizer_class: 'CLIPTokenizer',
  })
}

await pictures()
await videos()
readingModels()
await searchModels()
