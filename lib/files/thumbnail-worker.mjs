// Dedicated sharp thumbnail resize worker. Runs in a forked child process so
// libvips/sharp decoding and WebP encoding use their own libuv thread pool
// instead of starving concurrent HTTP file I/O in the web server.
//
// Messages in:  { id, source, width, maxPixels, timeoutSeconds }
// Messages out: { ready: true } once listening, then
//               { id, result: Buffer | null } or { id, error: string }.
import sharp from 'sharp'

// Every image arrives as a fresh buffer, so libvips' operation cache never
// answers a request and only inflates RSS.
sharp.cache(false)
// Cap libvips worker threads so multi-core Linux hosts don't spawn a thread
// (and glibc malloc arena) per core while keeping parallel WebP encoding.
sharp.concurrency(2)

function withTimeout(promise, seconds) {
  let timer
  // Swallow late rejections if the timeout wins the race first.
  promise.catch(() => {})
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`Thumbnail resize timed out after ${seconds}s`)),
        seconds * 1000
      )
      timer.unref()
    }),
  ]).finally(() => clearTimeout(timer))
}

async function resize(source, width, maxPixels, timeoutSeconds) {
  const image = sharp(source, {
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
      .timeout({ seconds: timeoutSeconds })
      .toBuffer()
  )
}

process.on('message', async (message) => {
  const { id, source, width, maxPixels, timeoutSeconds } = message
  try {
    const result = await withTimeout(
      resize(source, width, maxPixels, timeoutSeconds),
      timeoutSeconds
    )
    process.send({ id, result })
  } catch (error) {
    process.send({ id, error: error.message })
  }
})

// The server going away closes the IPC channel; nothing is left to answer.
process.on('disconnect', () => process.exit(0))
process.send({ ready: true })
