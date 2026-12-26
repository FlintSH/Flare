import { type ChildProcess, fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import sharp from 'sharp'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'

import { expectThumbnail, resizedThumbnail } from '@/lib/files/thumbnail'

const worker = join(process.cwd(), 'lib/files/thumbnail-worker.mjs')
const mocks = vi.hoisted(() => ({
  script: '',
  children: [] as ChildProcess[],
  ready: null as Promise<unknown> | null,
  read: vi.fn(),
}))
vi.mock('@/lib/storage', () => ({
  getStorageProvider: async () => ({
    getFileStream: mocks.read,
  }),
}))
vi.mock('@/lib/runtime/child-scripts', () => ({
  childScriptPath: () => mocks.script,
}))
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  // Three images at a time, whatever this machine has.
  availableParallelism: () => 8,
}))
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return {
    ...actual,
    fork: (...args: Parameters<typeof actual.fork>) => {
      const child = actual.fork(...args)
      mocks.children.push(child)
      mocks.ready = once(child, 'message')
      return child
    },
  }
})

let png: Buffer
let folder = ''
const thumbnail = (name: string) =>
  resizedThumbnail({ id: name, path: `uploads/${name}`, size: 1 }, 256)
const width = async (image: Buffer | null) =>
  (await sharp(image!).metadata()).width

/** A stand-in worker that runs `code` for each message. */
function standIn(name: string, code: string) {
  const path = join(folder, name)
  writeFileSync(
    path,
    `let count = 0
process.on('message', ({ id }) => { count++; ${code} })
process.on('disconnect', () => process.exit(0))
process.send({ ready: true })`
  )
  return path
}

beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), 'flare-thumbnail-worker-'))
  png = await sharp({
    create: { width: 1200, height: 300, channels: 3, background: '#3366cc' },
  })
    .png()
    .toBuffer()
  mocks.read.mockImplementation(async () => Readable.from([png]))
})
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const child of mocks.children.splice(0)) {
    if (child.exitCode !== null || child.signalCode !== null) continue
    child.kill('SIGKILL')
    await once(child, 'exit')
  }
})
afterAll(() => rmSync(folder, { recursive: true, force: true }))

it('starts the worker ahead of an image it can resize, and of nothing else', async () => {
  mocks.script = worker
  expectThumbnail('image/svg+xml')
  expectThumbnail('video/mp4')
  expect(mocks.children).toHaveLength(0)
  expectThumbnail('image/png')
  expect(mocks.children).toHaveLength(1)
  expect(await width(await thumbnail('expected.png'))).toBe(256)
  expect(mocks.children).toHaveLength(1)
})

it('sends the originals when the worker cannot start, and tries again', async () => {
  mocks.script = join(folder, 'missing.mjs')
  expect(await thumbnail('unstarted.png')).toBeNull()
  mocks.script = worker
  expect(await width(await thumbnail('unstarted.png'))).toBe(256)
})

it('forgets every image a crashed worker had, so each is resized on its next request', async () => {
  mocks.script = standIn(
    'crash.mjs',
    "if (count === 3) process.kill(process.pid, 'SIGKILL')"
  )
  const names = ['crash-1.png', 'crash-2.png', 'crash-3.png']
  expect(await Promise.all(names.map(thumbnail))).toEqual([null, null, null])
  mocks.script = worker
  for (const name of names) expect(await width(await thumbnail(name))).toBe(256)
  expect(mocks.children).toHaveLength(2)
})

it('remembers an image the worker could not resize', async () => {
  mocks.script = worker
  const cutOff = png.subarray(0, png.length - 100)
  mocks.read.mockResolvedValueOnce(Readable.from([cutOff]))
  expect(await thumbnail('corrupt.png')).toBeNull()
  expect(mocks.children).toHaveLength(1)
  // Storage would now answer with the whole image.
  expect(await thumbnail('corrupt.png')).toBeNull()
})

it('stops a worker that never answers and forgets its image', async () => {
  mocks.script = standIn('hang.mjs', '')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let done = false
  const copy = thumbnail('hung.png').finally(() => (done = true))
  await vi.waitFor(() => expect(mocks.children).toHaveLength(1))
  await mocks.ready
  // The worker has 20 seconds for an image and five more to say so.
  await vi.advanceTimersByTimeAsync(24_000)
  expect(done).toBe(false)
  await vi.advanceTimersByTimeAsync(1000)
  expect(await copy).toBeNull()
  vi.useRealTimers()
  mocks.script = worker
  expect(await width(await thumbnail('hung.png'))).toBe(256)
})

it.each([
  [undefined, '2'],
  ['4', '4'],
])('gives the worker MALLOC_ARENA_MAX %s as %s', async (set, given) => {
  vi.stubEnv('MALLOC_ARENA_MAX', set)
  mocks.script = standIn(
    'env.mjs',
    'process.send({ id, result: Buffer.from(process.env.MALLOC_ARENA_MAX) })'
  )
  expect(String(await thumbnail(`env-${given}.png`))).toBe(given)
})

it('answers for an image past a limit, goes on with the next and exits with the server', async () => {
  const child = fork(worker, [], { serialization: 'advanced' })
  await once(child, 'message')
  const ask = async (limits: object) => {
    child.send({
      id: 1,
      source: png,
      width: 256,
      maxPixels: 1e8,
      timeoutSeconds: 20,
      ...limits,
    })
    return (await once(child, 'message'))[0]
  }
  expect((await ask({ timeoutSeconds: 0 })).error).toMatch('timed out')
  expect((await ask({ maxPixels: 100 })).error).toMatch('pixel limit')
  expect(await width((await ask({})).result)).toBe(256)
  child.disconnect()
  expect(await once(child, 'exit')).toEqual([0, null])
})
