// Dedicated sharp thumbnail resize worker. Runs in a forked child process so
// libvips/sharp decoding and WebP encoding use their own libuv thread pool
// instead of starving concurrent HTTP file I/O in the web server.
//
// Messages in:  { id, source, width, maxPixels?, timeoutSeconds? }
// Messages out: { ready: true } once listening, then
//               { id, result: Buffer | null } or { id, error: string }.
import sharp from 'sharp'

// Every image arrives as a fresh buffer, so libvips' operation cache never
// answers a request and only inflates RSS.
sharp.cache(false)
// Cap libvips worker threads so multi-core Linux hosts don't spawn a thread
// (and glibc malloc arena) per core while keeping parallel WebP encoding.
sharp.concurrency(2)

const DEFAULT_MAX_PIXELS = 100_000_000
const DEFAULT_TIMEOUT_SECONDS = 20

function toBuffer(source) {
  if (Buffer.isBuffer(source)) return source
  if (ArrayBuffer.isView(source)) {
    return Buffer.from(source.buffer, source.byteOffset, source.byteLength)
  }
  if (typeof source === 'string') return Buffer.from(source, 'base64')
  throw new TypeError(
    'Thumbnail source must be a Buffer, typed array, or base64 string'
  )
}

function send(message) {
  if (process.connected && typeof process.send === 'function') {
    process.send(message)
  }
}

function withTimeout(promise, seconds) {
  const ms = Math.max(1, Math.ceil(seconds * 1000))
  let timer
  // Swallow late rejections if the timeout wins the race first.
  promise.catch(() => {})
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`Thumbnail resize timed out after ${seconds}s`)),
        ms
      )
      timer.unref()
    }),
  ]).finally(() => clearTimeout(timer))
}

async function resize(source, width, maxPixels, timeoutSeconds) {
  const buffer = toBuffer(source)
  const image = sharp(buffer, {
    limitInputPixels: maxPixels,
    sequentialRead: true,
  })
  // An animated WebP or AVIF would lose its frames too.
  if (((await image.metadata()).pages ?? 1) > 1) return null
  return (
    image
      // Turn the pixels the way the camera recorded, as a browser shows them.
      .rotate()
      .resize({ width, withoutEnlargement: true })
      .webp({ quality: 75 })
      .timeout({ seconds: Math.max(1, Math.ceil(timeoutSeconds)) })
      .toBuffer()
  )
}

process.on('message', async (message) => {
  if (!message || typeof message.id !== 'number') return
  const { id } = message
  try {
    const { width } = message
    if (!Number.isInteger(width) || width <= 0) {
      throw new RangeError('Thumbnail width must be a positive integer')
    }
    const maxPixels =
      typeof message.maxPixels === 'number' && message.maxPixels > 0
        ? message.maxPixels
        : DEFAULT_MAX_PIXELS
    const timeoutSeconds =
      typeof message.timeoutSeconds === 'number' && message.timeoutSeconds > 0
        ? message.timeoutSeconds
        : DEFAULT_TIMEOUT_SECONDS
    const result = await withTimeout(
      resize(message.source, width, maxPixels, timeoutSeconds),
      timeoutSeconds
    )
    send({ id, result })
  } catch (error) {
    send({
      id,
      error: error instanceof Error ? error.message : String(error),
    })
  }
})

// The server going away closes the IPC channel; nothing is left to answer.
process.on('disconnect', () => process.exit(0))
send({ ready: true })
