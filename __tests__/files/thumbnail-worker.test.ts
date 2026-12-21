import { type ChildProcess, execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { crc32 } from 'node:zlib'
import sharp from 'sharp'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { resizedThumbnail } from '@/lib/files/thumbnail'

const mocks = vi.hoisted(() => ({
  getFileStream: vi.fn(),
  cores: 8,
}))
vi.mock('@/lib/storage', () => ({
  getStorageProvider: async () => ({ getFileStream: mocks.getFileStream }),
}))
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  availableParallelism: () => mocks.cores,
}))

type Kept = {
  cached: Map<string, Buffer | null>
  bytes: number
  making: Map<string, unknown>
  running: number
  waiting: unknown[]
}

type WorkerState = {
  child: ChildProcess | null
  ready: Promise<ChildProcess> | null
  pending: Map<number, unknown>
  nextId: number
  idle: ReturnType<typeof setTimeout> | null
  scriptPath?: string
  idleMs?: number
  requestMs?: number
  graceMs?: number
  startupMs?: number
}

const kept = () =>
  (globalThis as unknown as Record<symbol, Kept>)[
    Symbol.for('flare.files.thumbnails')
  ]

const workerState = () =>
  (globalThis as unknown as Record<symbol, WorkerState>)[
    Symbol.for('flare.files.thumbnailWorker')
  ]

const stored = new Map<string, Buffer>()
function file(name: string, bytes?: Buffer, size = 1) {
  const path = `uploads/worker-test/${name}`
  if (bytes) stored.set(path, bytes)
  return { id: name, path, size }
}

const solid = (width: number, height: number, background = '#3366cc') =>
  sharp({ create: { width, height, channels: 3, background } })

const animation = () =>
  Promise.all(
    ['#ff0000', '#00ff00', '#0000ff'].map((background) =>
      solid(64, 48, background).png().toBuffer()
    )
  ).then((frames) => sharp(frames, { join: { animated: true } }))

function asAnimatedPng(png: Buffer) {
  const body = Buffer.alloc(12)
  body.write('acTL', 0, 'latin1')
  body.writeUInt32BE(2, 4)
  const chunk = Buffer.alloc(20)
  chunk.writeUInt32BE(8, 0)
  body.copy(chunk, 4)
  chunk.writeUInt32BE(crc32(body), 16)
  const header = 8 + 25
  return Buffer.concat([png.subarray(0, header), chunk, png.subarray(header)])
}

const describeImage = async (bytes: Buffer | null) => {
  expect(bytes).toBeInstanceOf(Buffer)
  const { format, width, height, orientation } = await sharp(bytes!).metadata()
  return { format, width, height, orientation }
}

function stopCurrentWorker() {
  const ws = workerState()
  if (ws.idle) {
    clearTimeout(ws.idle)
    ws.idle = null
  }
  if (ws.child) {
    try {
      ws.child.kill('SIGKILL')
    } catch {
      // Already exited.
    }
    ws.child = null
  }
  ws.ready = null
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const images = {} as Record<
  | 'png'
  | 'jpeg'
  | 'webp'
  | 'avif'
  | 'turned'
  | 'animatedWebp'
  | 'animatedPng'
  | 'corruptPng'
  | 'svg'
  | 'garbage',
  Buffer
>

let fixtureDir = ''
let hangWorkerPath = ''
let crashWorkerPath = ''
let failStartWorkerPath = ''
let envProbeWorkerPath = ''
let slowWorkerPath = ''
const originalInProcessEnv = process.env.FLARE_THUMBNAIL_IN_PROCESS
const originalMallocArenaMax = process.env.MALLOC_ARENA_MAX

beforeAll(async () => {
  images.png = await solid(1200, 300).png().toBuffer()
  images.jpeg = await solid(900, 600).jpeg().toBuffer()
  images.webp = await solid(800, 400).webp().toBuffer()
  images.avif = await solid(800, 400).avif().toBuffer()
  images.turned = await solid(1200, 600)
    .jpeg()
    .withMetadata({ orientation: 6 })
    .toBuffer()
  images.animatedWebp = await (await animation()).webp().toBuffer()
  images.animatedPng = asAnimatedPng(images.png)
  // Valid PNG signature + IHDR prefix followed by truncated garbage so
  // fileTypeFromBuffer accepts it as image/png and sharp rejects it.
  images.corruptPng = Buffer.concat([
    images.png.subarray(0, 24),
    Buffer.from('corrupt-truncated-data'),
  ])
  images.svg = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="480" fill="red"/></svg>'
  )
  images.garbage = Buffer.from('not an image at all')

  fixtureDir = mkdtempSync(join(tmpdir(), 'flare-thumb-worker-'))
  hangWorkerPath = join(fixtureDir, 'hang-worker.mjs')
  writeFileSync(
    hangWorkerPath,
    [
      'process.on("message", () => {});',
      'process.on("disconnect", () => process.exit(0));',
      'process.send({ ready: true });',
    ].join('\n')
  )

  crashWorkerPath = join(fixtureDir, 'crash-worker.mjs')
  writeFileSync(
    crashWorkerPath,
    [
      'process.on("message", () => { process.kill(process.pid, "SIGKILL"); });',
      'process.on("disconnect", () => process.exit(0));',
      'process.send({ ready: true });',
    ].join('\n')
  )

  failStartWorkerPath = join(fixtureDir, 'fail-start-worker.mjs')
  writeFileSync(
    failStartWorkerPath,
    'console.error("simulated startup failure"); process.exit(1);\n'
  )

  envProbeWorkerPath = join(fixtureDir, 'env-probe-worker.mjs')
  writeFileSync(
    envProbeWorkerPath,
    [
      'process.on("message", (msg) => {',
      '  if (!msg || typeof msg.id !== "number") return;',
      '  const payload = Buffer.from(JSON.stringify({',
      '    execArgv: process.execArgv,',
      '    mallocArenaMax: process.env.MALLOC_ARENA_MAX ?? null,',
      '  }));',
      '  process.send({ id: msg.id, result: payload });',
      '});',
      'process.on("disconnect", () => process.exit(0));',
      'process.send({ ready: true });',
    ].join('\n')
  )

  // Answers a 1920-wide job the way the real worker answers an image that
  // runs out of time, at its limit, and any other job 100 ms after it arrives.
  slowWorkerPath = join(fixtureDir, 'slow-worker.mjs')
  writeFileSync(
    slowWorkerPath,
    [
      'process.on("message", (msg) => {',
      '  if (!msg || typeof msg.id !== "number") return;',
      '  if (msg.width === 1920) {',
      '    const error = `Thumbnail resize timed out after ${msg.timeoutSeconds}s`;',
      '    setTimeout(() => process.send({ id: msg.id, error }), msg.timeoutSeconds * 1000);',
      '    return;',
      '  }',
      '  setTimeout(() => process.send({ id: msg.id, result: Buffer.from("resized") }), 100);',
      '});',
      'process.on("disconnect", () => process.exit(0));',
      'process.send({ ready: true });',
    ].join('\n')
  )
})

afterAll(() => {
  stopCurrentWorker()
  if (originalInProcessEnv === undefined) {
    delete process.env.FLARE_THUMBNAIL_IN_PROCESS
  } else {
    process.env.FLARE_THUMBNAIL_IN_PROCESS = originalInProcessEnv
  }
  if (originalMallocArenaMax === undefined) {
    delete process.env.MALLOC_ARENA_MAX
  } else {
    process.env.MALLOC_ARENA_MAX = originalMallocArenaMax
  }
  if (fixtureDir) rmSync(fixtureDir, { recursive: true, force: true })
})

beforeEach(() => {
  stopCurrentWorker()
  const state = kept()
  state.cached.clear()
  state.bytes = 0
  state.making.clear()
  state.running = 0
  state.waiting.length = 0

  const ws = workerState()
  ws.scriptPath = undefined
  ws.idleMs = undefined
  ws.requestMs = undefined
  ws.graceMs = undefined
  ws.startupMs = undefined
  ws.pending.clear()

  // Explicitly opt into the forked worker inside Vitest.
  process.env.FLARE_THUMBNAIL_IN_PROCESS = '0'

  stored.clear()
  mocks.cores = 8
  mocks.getFileStream.mockReset().mockImplementation(async (path: string) => {
    const bytes = stored.get(path)
    if (!bytes)
      throw Object.assign(new Error('No such object'), { code: 'ENOENT' })
    return Readable.from([bytes])
  })
})

afterEach(() => {
  stopCurrentWorker()
  const ws = workerState()
  ws.scriptPath = undefined
  ws.idleMs = undefined
  ws.requestMs = undefined
  ws.graceMs = undefined
  ws.startupMs = undefined
  if (originalInProcessEnv === undefined) {
    delete process.env.FLARE_THUMBNAIL_IN_PROCESS
  } else {
    process.env.FLARE_THUMBNAIL_IN_PROCESS = originalInProcessEnv
  }
  if (originalMallocArenaMax === undefined) {
    delete process.env.MALLOC_ARENA_MAX
  } else {
    process.env.MALLOC_ARENA_MAX = originalMallocArenaMax
  }
})

describe('isolated thumbnail worker process', () => {
  it('lazily spawns a real forked worker and resizes PNG, JPEG, WebP, AVIF, and EXIF-rotated images', async () => {
    expect(workerState().child).toBeNull()

    const pngCopy = await resizedThumbnail(file('wide.png', images.png), 384)
    expect(await describeImage(pngCopy)).toEqual({
      format: 'webp',
      width: 384,
      height: 96,
      orientation: undefined,
    })

    const workerPid = workerState().child?.pid
    expect(workerPid).toBeTypeOf('number')
    expect(workerPid).not.toBe(process.pid)

    const jpegCopy = await resizedThumbnail(file('photo.jpg', images.jpeg), 256)
    expect(await describeImage(jpegCopy)).toEqual({
      format: 'webp',
      width: 256,
      height: 171,
      orientation: undefined,
    })
    // Reuses the same warm worker process.
    expect(workerState().child?.pid).toBe(workerPid)

    const webpCopy = await resizedThumbnail(
      file('still.webp', images.webp),
      1920
    )
    expect(await describeImage(webpCopy)).toEqual({
      format: 'webp',
      width: 800,
      height: 400,
      orientation: undefined,
    })

    const avifCopy = await resizedThumbnail(
      file('still.avif', images.avif),
      384
    )
    expect(await describeImage(avifCopy)).toEqual({
      format: 'webp',
      width: 384,
      height: 192,
      orientation: undefined,
    })

    const turnedCopy = await resizedThumbnail(
      file('turned.jpg', images.turned),
      256
    )
    expect(await describeImage(turnedCopy)).toEqual({
      format: 'webp',
      width: 256,
      height: 512,
      orientation: undefined,
    })
    expect(workerState().child?.pid).toBe(workerPid)
  })

  it('handles animated images, non-resizable types, and corrupt payloads without killing the worker', async () => {
    // Warm up the worker first.
    expect(
      await resizedThumbnail(file('warmup.png', images.png), 256)
    ).toBeInstanceOf(Buffer)
    const workerPid = workerState().child?.pid
    expect(workerPid).toBeTypeOf('number')

    expect(
      await resizedThumbnail(file('anim.webp', images.animatedWebp), 256)
    ).toBeNull()
    expect(
      await resizedThumbnail(file('anim.png', images.animatedPng), 256)
    ).toBeNull()
    expect(
      await resizedThumbnail(file('vector.svg', images.svg), 256)
    ).toBeNull()
    expect(
      await resizedThumbnail(file('bad.png', images.garbage), 256)
    ).toBeNull()
    expect(
      await resizedThumbnail(file('corrupt.png', images.corruptPng), 256)
    ).toBeNull()
    // The worker's own answer about an image is kept, so it isn't sent again.
    const corruptKey = 'corrupt.png:uploads/worker-test/corrupt.png:256'
    expect(kept().cached.has(corruptKey)).toBe(true)
    expect(kept().cached.get(corruptKey)).toBeNull()

    // Worker stays healthy and answers subsequent valid images.
    expect(workerState().child?.pid).toBe(workerPid)
    expect(
      await describeImage(
        await resizedThumbnail(file('after-errors.jpg', images.jpeg), 256)
      )
    ).toMatchObject({ format: 'webp', width: 256, height: 171 })
  })

  it('handles concurrent thumbnail bursts cleanly over IPC', async () => {
    const copies = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        resizedThumbnail(
          file(
            `burst-${index}.png`,
            index % 2 === 0 ? images.png : images.jpeg
          ),
          256
        )
      )
    )
    for (let index = 0; index < copies.length; index++) {
      expect(await describeImage(copies[index])).toMatchObject({
        format: 'webp',
        width: 256,
        height: index % 2 === 0 ? 64 : 171,
      })
    }
    expect(kept().running).toBe(0)
    expect(kept().waiting).toHaveLength(0)
    expect(workerState().pending.size).toBe(0)
  })

  it('exits after idle timeout and lazily respawns on the next resize', async () => {
    workerState().idleMs = 120
    const first = await resizedThumbnail(file('idle-1.png', images.png), 256)
    expect(await describeImage(first)).toMatchObject({
      format: 'webp',
      width: 256,
    })

    const firstPid = workerState().child?.pid
    expect(firstPid).toBeTypeOf('number')

    await vi.waitFor(
      () => {
        expect(workerState().child?.pid ?? null).toBeNull()
        expect(isProcessAlive(firstPid!)).toBe(false)
      },
      { timeout: 3000 }
    )

    const second = await resizedThumbnail(file('idle-2.jpg', images.jpeg), 256)
    expect(await describeImage(second)).toMatchObject({
      format: 'webp',
      width: 256,
      height: 171,
    })
    const secondPid = workerState().child?.pid
    expect(secondPid).toBeTypeOf('number')
    expect(secondPid).not.toBe(firstPid)
  })

  it('automatically respawns after an unexpected worker exit while idle', async () => {
    expect(
      await resizedThumbnail(file('before-kill.png', images.png), 256)
    ).toBeInstanceOf(Buffer)
    const deadPid = workerState().child!.pid!
    process.kill(deadPid, 'SIGKILL')

    await vi.waitFor(
      () => {
        expect(workerState().child?.pid ?? null).toBeNull()
      },
      { timeout: 3000 }
    )

    const after = await resizedThumbnail(
      file('after-kill.jpg', images.jpeg),
      256
    )
    expect(await describeImage(after)).toMatchObject({
      format: 'webp',
      width: 256,
      height: 171,
    })
    expect(workerState().child?.pid).toBeTypeOf('number')
    expect(workerState().child?.pid).not.toBe(deadPid)
  })

  it('isolates mid-job worker crashes without retrying toxic input in-process, then recovers', async () => {
    workerState().scriptPath = crashWorkerPath
    // A worker that crashes mid-job must return null (never crash host or run
    // the crashing image in-process) and clear the dead worker.
    expect(
      await resizedThumbnail(file('poison.png', images.png), 256)
    ).toBeNull()
    expect(workerState().child).toBeNull()
    expect(workerState().pending.size).toBe(0)

    // Subsequent jobs respawn cleanly on the real worker.
    workerState().scriptPath = undefined
    const recovered = await resizedThumbnail(
      file('recovered.png', images.png),
      256
    )
    expect(await describeImage(recovered)).toMatchObject({
      format: 'webp',
      width: 256,
      height: 64,
    })
    expect(workerState().child?.pid).toBeTypeOf('number')

    // The crash says nothing about the image, so it is resized next time.
    expect(
      await describeImage(await resizedThumbnail(file('poison.png'), 256))
    ).toMatchObject({ format: 'webp', width: 256, height: 64 })
  })

  it('forgets every image a killed worker had in flight, so each is resized on its next request', async () => {
    workerState().scriptPath = hangWorkerPath
    const names = ['in-flight-1.png', 'in-flight-2.jpg', 'in-flight-3.png']
    const first = names.map((name) =>
      resizedThumbnail(
        file(name, name.endsWith('.jpg') ? images.jpeg : images.png),
        256
      )
    )
    await vi.waitFor(() => expect(workerState().pending.size).toBe(3), {
      timeout: 3000,
    })
    process.kill(workerState().child!.pid!, 'SIGKILL')

    expect(await Promise.all(first)).toEqual([null, null, null])
    expect(kept().cached.size).toBe(0)
    expect(workerState().pending.size).toBe(0)

    workerState().scriptPath = undefined
    for (const name of names) {
      expect(
        await describeImage(await resizedThumbnail(file(name), 256))
      ).toMatchObject({ format: 'webp', width: 256 })
    }
  })

  it('remembers an image the worker reports as too slow, without stopping the worker or other images', async () => {
    workerState().scriptPath = slowWorkerPath
    workerState().requestMs = 200
    workerState().graceMs = 1000
    expect(await resizedThumbnail(file('warm.png', images.png), 256)).toEqual(
      Buffer.from('resized')
    )
    const workerPid = workerState().child!.pid!

    const slow = resizedThumbnail(file('slow.png', images.png), 1920)
    await new Promise((resolve) => setTimeout(resolve, 150))
    // Still being made when the slow image runs out of time.
    const other = resizedThumbnail(file('other.png', images.png), 256)

    expect(await slow).toBeNull()
    expect(await other).toEqual(Buffer.from('resized'))
    expect(workerState().child?.pid).toBe(workerPid)
    expect(isProcessAlive(workerPid)).toBe(true)
    const slowKey = 'slow.png:uploads/worker-test/slow.png:1920'
    expect(kept().cached.has(slowKey)).toBe(true)
    expect(kept().cached.get(slowKey)).toBeNull()
  })

  it('kills a worker that stops answering without remembering its image, then recovers', async () => {
    workerState().scriptPath = hangWorkerPath
    workerState().requestMs = 150
    workerState().graceMs = 50

    expect(await resizedThumbnail(file('hung.png', images.png), 256)).toBeNull()
    expect(workerState().child).toBeNull()
    expect(workerState().pending.size).toBe(0)
    expect(kept().cached.size).toBe(0)

    workerState().scriptPath = undefined
    workerState().requestMs = undefined
    workerState().graceMs = undefined
    const recovered = await resizedThumbnail(
      file('after-timeout.jpg', images.jpeg),
      256
    )
    expect(await describeImage(recovered)).toMatchObject({
      format: 'webp',
      width: 256,
      height: 171,
    })
    expect(
      await describeImage(await resizedThumbnail(file('hung.png'), 256))
    ).toMatchObject({ format: 'webp', width: 256, height: 64 })
  })

  it('falls back to in-process sharp when FLARE_THUMBNAIL_IN_PROCESS=1 or in default Vitest mode', async () => {
    process.env.FLARE_THUMBNAIL_IN_PROCESS = '1'
    const forced = await resizedThumbnail(
      file('in-proc-1.png', images.png),
      256
    )
    expect(await describeImage(forced)).toMatchObject({
      format: 'webp',
      width: 256,
      height: 64,
    })
    expect(workerState().child).toBeNull()

    delete process.env.FLARE_THUMBNAIL_IN_PROCESS
    const defaultTest = await resizedThumbnail(
      file('in-proc-2.jpg', images.jpeg),
      256
    )
    expect(await describeImage(defaultTest)).toMatchObject({
      format: 'webp',
      width: 256,
      height: 171,
    })
    expect(workerState().child).toBeNull()
  })

  it('falls back to in-process sharp when the worker script is missing or fails to start', async () => {
    workerState().scriptPath = join(fixtureDir, 'does-not-exist.mjs')
    const missingFallback = await resizedThumbnail(
      file('missing-worker.png', images.png),
      256
    )
    expect(await describeImage(missingFallback)).toMatchObject({
      format: 'webp',
      width: 256,
      height: 64,
    })
    expect(workerState().child).toBeNull()

    workerState().scriptPath = failStartWorkerPath
    const startupFallback = await resizedThumbnail(
      file('failed-start.jpg', images.jpeg),
      256
    )
    expect(await describeImage(startupFallback)).toMatchObject({
      format: 'webp',
      width: 256,
      height: 171,
    })
    expect(workerState().child).toBeNull()
  })

  it('caps worker V8 heap and defaults MALLOC_ARENA_MAX to 2 while respecting overrides', async () => {
    workerState().scriptPath = envProbeWorkerPath
    delete process.env.MALLOC_ARENA_MAX

    const defaultBuf = await resizedThumbnail(
      file('probe-default.png', images.png),
      256
    )
    expect(defaultBuf).toBeInstanceOf(Buffer)
    expect(JSON.parse(defaultBuf!.toString('utf8'))).toEqual({
      execArgv: ['--max-old-space-size=192'],
      mallocArenaMax: '2',
    })

    stopCurrentWorker()
    process.env.MALLOC_ARENA_MAX = '4'
    const overrideBuf = await resizedThumbnail(
      file('probe-override.png', images.png),
      256
    )
    expect(overrideBuf).toBeInstanceOf(Buffer)
    expect(JSON.parse(overrideBuf!.toString('utf8'))).toEqual({
      execArgv: ['--max-old-space-size=192'],
      mallocArenaMax: '4',
    })
  })

  it('does not block parent process exit when idle and exits cleanly on disconnect', async () => {
    const workerScript = join(
      process.cwd(),
      'lib',
      'files',
      'thumbnail-worker.mjs'
    )
    const probe = [
      'import { fork } from "node:child_process";',
      'const child = fork(process.argv[1], [], { serialization: "advanced", execArgv: [], stdio: ["ignore", "ignore", "pipe", "ipc"] });',
      'child.stderr?.unref?.();',
      'child.on("message", (msg) => {',
      '  if (msg.ready) {',
      '    child.send({ id: 1, source: Buffer.from(process.argv[2], "base64"), width: 256, maxPixels: 100000000, timeoutSeconds: 20 });',
      '    return;',
      '  }',
      '  if (msg.id === 1 && msg.result) {',
      '    process.stdout.write(String(child.pid));',
      '    child.unref();',
      '    child.channel?.unref?.();',
      '    const idle = setTimeout(() => child.kill("SIGTERM"), 60000);',
      '    idle.unref();',
      '  }',
      '});',
    ].join('\n')

    const output = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        probe,
        workerScript,
        images.png.toString('base64'),
      ],
      { timeout: 5000, encoding: 'utf8' }
    )
    const workerPid = Number(output.trim())
    expect(workerPid).toBeGreaterThan(0)
    await vi.waitFor(
      () => {
        expect(isProcessAlive(workerPid)).toBe(false)
      },
      { timeout: 3000 }
    )
  })
})
