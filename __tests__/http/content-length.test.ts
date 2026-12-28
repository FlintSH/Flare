import { createApp } from '@/server/app'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { chmod, mkdtemp, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { type Socket, connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { gunzipSync } from 'node:zlib'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { configureAuditWriter } from '@/lib/audit'
import {
  SIZED_BODY_BUDGET,
  SIZED_BODY_BYTES,
  type SizedBodyReservation,
  reserveSizedBody,
  sizedBodyBytesHeld,
} from '@/lib/files/sized-body'
import { MAX_COMPRESSED_BYTES } from '@/lib/http/compression'

// What Bun.serve puts on the wire is the contract here: these tests run on
// Bun (CI's "Bun Runtime Tests" step) and are skipped under Node.
const onBun = typeof Bun !== 'undefined'

const mocks = vi.hoisted(() => ({
  file: null as null | Record<string, unknown>,
  storage: null as unknown,
  onCount: null as null | (() => Promise<void>),
  opened: 0,
}))

// Under Bun, Vitest's import of zod loses the `z` and default exports that
// zod aliases from its own namespace; plain Bun keeps them. Every other zod
// export is the same namespace, so put them back.
vi.mock('zod', async (importOriginal) => {
  const actual = await importOriginal<typeof import('zod')>()
  return { ...actual, z: actual, default: actual }
})
vi.mock('@/lib/database/counts', () => ({
  countFile: async () => mocks.onCount?.(),
}))
vi.mock('@/lib/database/prisma', () => {
  const find = async () => mocks.file
  return {
    prisma: {
      file: {
        findUnique: find,
        findFirst: find,
      },
      user: { findUnique: async () => null, findFirst: async () => null },
    },
  }
})
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  getAccessSession: async () => null,
}))
vi.mock('@/lib/auth/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/server')>()),
  getServerSession: async () => null,
}))
vi.mock('@/lib/config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/config')>()
  return {
    ...actual,
    getConfig: async () => actual.DEFAULT_CONFIG,
    getConfigOrDefaults: async () => actual.DEFAULT_CONFIG,
  }
})
vi.mock('@/lib/storage', () => ({
  getStorageProvider: async () => mocks.storage,
}))

let root = ''
let port = 0
let stopServer: (() => void) | null = null
const small = Buffer.from('0123456789abcdef')
// Past 1 MiB Bun sends a local file with sendfile.
const large = Buffer.alloc(1_500_000, 7).map((_, i) => i % 251)
const MiB = 1024 * 1024
// Objects from storage without a local path are read into memory up to 8 MiB.
const pattern = (length: number) =>
  Buffer.alloc(length).map((_, i) => (i * 7) % 253)
const sized = {
  'b2m.bin': pattern(2 * MiB),
  'b8m.bin': pattern(SIZED_BODY_BYTES),
  'b9m.bin': pattern(SIZED_BODY_BYTES + MiB),
}

/** Storage that sends 64 KiB every 50 ms: 2 MiB takes 1.6 s. */
function slowly(stream: Readable) {
  return Readable.from(
    (async function* () {
      for await (const chunk of stream) {
        await sleep(50)
        yield chunk
      }
    })(),
    { objectMode: false }
  )
}

function storage(kind: 'local' | 's3' | 'slow-s3') {
  const at = (path: string) => join(root, path)
  return {
    kind: kind === 'slow-s3' ? 's3' : kind,
    ...(kind === 'local' && { localPath: at }),
    getFileSize: async (path: string) => (await stat(at(path))).size,
    getFileStream: async (
      path: string,
      range?: { start?: number; end?: number },
      signal?: AbortSignal
    ) => {
      mocks.opened++
      const stream = createReadStream(at(path), { ...range, signal })
      return kind === 'slow-s3' ? slowly(stream) : stream
    },
    getDownloadUrl: async () => null,
    getPublicUrl: async () => null,
  }
}

function fileRow(name: string, mimeType = 'application/octet-stream') {
  return {
    id: `file-${name}`,
    name,
    urlPath: `/owner/${name}`,
    path: name,
    mimeType,
    userId: 'owner',
    visibility: 'PUBLIC',
    password: null,
    size: 1,
  }
}

type Wire = {
  status: number
  headers: Map<string, string[]>
  header: (name: string) => string | undefined
  body: Buffer
}

function dechunk(body: Buffer): Buffer {
  const parts: Buffer[] = []
  let at = 0
  for (;;) {
    const end = body.indexOf('\r\n', at)
    const size = parseInt(body.subarray(at, end).toString('latin1'), 16)
    if (!size) return Buffer.concat(parts)
    parts.push(body.subarray(end + 2, end + 2 + size))
    at = end + 2 + size + 2
  }
}

/** One HTTP/1.1 exchange, read off the socket as the client gets it. */
async function wire(
  path: string,
  { method = 'GET', headers = {} as Record<string, string> } = {}
): Promise<Wire> {
  const socket = connect(port, '127.0.0.1')
  await once(socket, 'connect')
  socket.write(
    [
      `${method} ${path} HTTP/1.1`,
      `Host: 127.0.0.1:${port}`,
      'Connection: close',
      ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
      '',
      '',
    ].join('\r\n')
  )
  const chunks: Buffer[] = []
  for await (const chunk of socket) chunks.push(chunk as Buffer)
  const raw = Buffer.concat(chunks)
  const split = raw.indexOf('\r\n\r\n')
  const [statusLine, ...lines] = raw
    .subarray(0, split)
    .toString('latin1')
    .split('\r\n')
  const map = new Map<string, string[]>()
  for (const line of lines) {
    const colon = line.indexOf(':')
    const name = line.slice(0, colon).toLowerCase()
    map.set(name, [...(map.get(name) ?? []), line.slice(colon + 1).trim()])
  }
  let body: Buffer = raw.subarray(split + 4)
  if (map.get('transfer-encoding')?.[0] === 'chunked') body = dechunk(body)
  return {
    status: Number(statusLine.split(' ')[1]),
    headers: map,
    header: (name) => map.get(name)?.join(', '),
    body,
  }
}

/**
 * A client that reads the headers of a GET and then stops reading, as a slow
 * phone does, until it is told to go on or to leave.
 */
async function stalledClient(path: string) {
  const socket: Socket = connect(port, '127.0.0.1')
  await once(socket, 'connect')
  socket.write(
    `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`
  )
  const chunks: Buffer[] = []
  await new Promise<void>((resolve) => {
    const onData = (chunk: Buffer) => {
      chunks.push(chunk)
      if (!Buffer.concat(chunks).includes('\r\n\r\n')) return
      socket.pause()
      socket.off('data', onData)
      resolve()
    }
    socket.on('data', onData)
  })
  return {
    head: Buffer.concat(chunks).toString('latin1').split('\r\n\r\n')[0],
    async finish() {
      socket.resume()
      for await (const chunk of socket) chunks.push(chunk as Buffer)
      const raw = Buffer.concat(chunks)
      return raw.subarray(raw.indexOf('\r\n\r\n') + 4)
    },
    leave: () => socket.destroy(),
  }
}

type Answer = { status: number; headers: Map<string, string>; body: Buffer }

/** The complete HTTP/1.1 answers at the start of what one connection received. */
function answers(raw: Buffer): Answer[] {
  const out: Answer[] = []
  let at = 0
  for (;;) {
    const headEnd = raw.indexOf('\r\n\r\n', at)
    if (headEnd < 0) return out
    const [statusLine, ...lines] = raw
      .subarray(at, headEnd)
      .toString('latin1')
      .split('\r\n')
    const headers = new Map<string, string>()
    for (const line of lines) {
      const colon = line.indexOf(':')
      headers.set(
        line.slice(0, colon).toLowerCase(),
        line.slice(colon + 1).trim()
      )
    }
    let next = headEnd + 4
    let body: Buffer
    if (headers.get('transfer-encoding') === 'chunked') {
      const parts: Buffer[] = []
      for (;;) {
        const sizeEnd = raw.indexOf('\r\n', next)
        if (sizeEnd < 0) return out
        const size = parseInt(
          raw.subarray(next, sizeEnd).toString('latin1'),
          16
        )
        if (sizeEnd + 2 + size + 2 > raw.length) return out
        parts.push(raw.subarray(sizeEnd + 2, sizeEnd + 2 + size))
        next = sizeEnd + 2 + size + 2
        if (!size) break
      }
      body = Buffer.concat(parts)
    } else {
      const length = Number(headers.get('content-length') ?? 0)
      if (next + length > raw.length) return out
      body = raw.subarray(next, next + length)
      next += length
    }
    out.push({ status: Number(statusLine.split(' ')[1]), headers, body })
    at = next
  }
}

/** Sends every request in one write on one connection, then reads the answers. */
async function pipelined(paths: string[]) {
  const socket = connect(port, '127.0.0.1')
  await once(socket, 'connect')
  const chunks: Buffer[] = []
  let closed = false
  const settled = new Promise<void>((resolve) => {
    socket.on('data', (chunk: Buffer) => {
      chunks.push(chunk)
      if (answers(Buffer.concat(chunks)).length >= paths.length) resolve()
    })
    socket.on('close', () => {
      closed = true
      resolve()
    })
    setTimeout(resolve, 5_000)
  })
  socket.write(
    paths
      .map((path) => `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`)
      .join('')
  )
  await settled
  socket.destroy()
  return { answers: answers(Buffer.concat(chunks)), closed }
}

/** Wait for every body in memory to be let go. */
const allReleased = () =>
  vi.waitFor(() => expect(sizedBodyBytesHeld()).toBe(0), {
    timeout: 2000,
    interval: 25,
  })

const sha = (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex')

beforeAll(async () => {
  if (!onBun) return
  root = await mkdtemp(join(tmpdir(), 'flare-content-length-'))
  await writeFile(join(root, 'small.bin'), small)
  await writeFile(join(root, 'large.bin'), large)
  await writeFile(join(root, 'empty.bin'), '')
  for (const [name, bytes] of Object.entries(sized))
    await writeFile(join(root, name), bytes)
  const server = Bun.serve({ port: 0, fetch: createApp().fetch })
  port = server.port ?? 0
  stopServer = () => void server.stop(true)
})

afterAll(async () => {
  stopServer?.()
  if (root) await rm(root, { recursive: true, force: true })
})

beforeEach(() => {
  configureAuditWriter(async () => {})
  mocks.storage = storage('local')
  mocks.file = fileRow('small.bin')
  mocks.onCount = null
  mocks.opened = 0
})

describe.skipIf(!onBun)('file bytes on the wire', () => {
  for (const kind of ['local', 's3'] as const)
    describe(`${kind} storage`, () => {
      beforeEach(() => {
        mocks.storage = storage(kind)
      })

      it('sends whole files and ranges with Content-Length', async () => {
        for (const path of [
          '/owner/small.bin/raw',
          '/api/files/owner/small.bin',
          '/api/files/owner/small.bin?download=true',
        ]) {
          const whole = await wire(path)
          expect(whole.status).toBe(200)
          expect(whole.header('content-length')).toBe(String(small.length))
          expect(whole.header('transfer-encoding')).toBeUndefined()
          expect(sha(whole.body)).toBe(sha(small))

          const part = await wire(path, { headers: { Range: 'bytes=2-5' } })
          expect(part.status).toBe(206)
          expect(part.header('content-range')).toBe(`bytes 2-5/${small.length}`)
          expect(part.header('content-length')).toBe('4')
          expect(part.body.toString()).toBe('2345')
        }
      })

      it('sends the whole file when the client resumes another version', async () => {
        const path = '/owner/small.bin/raw'
        const etag = (await wire(path)).header('etag')!
        const resume = (tag: string) =>
          wire(path, { headers: { Range: 'bytes=2-5', 'If-Range': tag } })
        expect(await resume(etag)).toMatchObject({ status: 206 })
        const whole = await resume('"other"')
        expect(whole.status).toBe(200)
        expect(sha(whole.body)).toBe(sha(small))

        const known = await wire(path, { headers: { 'If-None-Match': etag } })
        expect(known).toMatchObject({ status: 304, body: Buffer.alloc(0) })
      })

      it('sends a short range of a large file with its length', async () => {
        mocks.file = fileRow('large.bin', 'video/mp4')
        const part = await wire('/owner/large.bin/raw', {
          headers: { Range: 'bytes=0-1' },
        })
        expect(part.status).toBe(206)
        expect(part.header('content-length')).toBe('2')
        expect(part.header('content-range')).toBe(`bytes 0-1/${large.length}`)
        expect([...part.body]).toEqual([...large.subarray(0, 2)])
      })

      it('answers ranges it cannot satisfy and an empty file', async () => {
        const unsatisfiable = await wire('/owner/small.bin/raw', {
          headers: { Range: `bytes=${small.length}-` },
        })
        expect(unsatisfiable.status).toBe(416)
        expect(unsatisfiable.header('content-range')).toBe(
          `bytes */${small.length}`
        )

        mocks.file = fileRow('empty.bin')
        const empty = await wire('/owner/empty.bin/raw')
        expect(empty.status).toBe(200)
        expect(empty.header('content-length')).toBe('0')
      })
    })

  it('sends a large local file with its length and every byte', async () => {
    mocks.file = fileRow('large.bin', 'video/mp4')
    const whole = await wire('/owner/large.bin/raw')
    expect(whole.status).toBe(200)
    expect(whole.header('content-length')).toBe(String(large.length))
    expect(whole.header('transfer-encoding')).toBeUndefined()
    expect(sha(whole.body)).toBe(sha(large))

    const tail = await wire('/owner/large.bin/raw', {
      headers: { Range: 'bytes=1000000-' },
    })
    expect(tail.status).toBe(206)
    expect(tail.header('content-length')).toBe(String(large.length - 1e6))
    expect(sha(tail.body)).toBe(sha(large.subarray(1e6)))
  })

  describe('objects from storage without a local path', () => {
    beforeEach(() => {
      mocks.storage = storage('s3')
    })

    it('sends objects of up to 8 MiB with their length and every byte', async () => {
      for (const name of ['b2m.bin', 'b8m.bin'] as const) {
        mocks.file = fileRow(name, 'video/mp4')
        for (const path of [
          `/owner/${name}/raw`,
          `/api/files/owner/${name}`,
          `/api/files/owner/${name}?download=true`,
        ]) {
          const whole = await wire(path)
          expect(whole.status).toBe(200)
          expect(whole.header('content-length')).toBe(
            String(sized[name].length)
          )
          expect(whole.header('transfer-encoding')).toBeUndefined()
          expect(sha(whole.body)).toBe(sha(sized[name]))
        }
      }
      await allReleased()
    })

    it('sends ranges of up to 8 MiB with their length and streams longer ones', async () => {
      const bytes = sized['b9m.bin']
      mocks.file = fileRow('b9m.bin', 'video/mp4')
      const exact = await wire('/owner/b9m.bin/raw', {
        headers: { Range: `bytes=0-${SIZED_BODY_BYTES - 1}` },
      })
      expect(exact.status).toBe(206)
      expect(exact.header('content-length')).toBe(String(SIZED_BODY_BYTES))
      expect(exact.header('transfer-encoding')).toBeUndefined()
      expect(sha(exact.body)).toBe(sha(bytes.subarray(0, SIZED_BODY_BYTES)))

      const tail = await wire('/api/files/owner/b9m.bin', {
        headers: { Range: 'bytes=-1048576' },
      })
      expect(tail.status).toBe(206)
      expect(tail.header('content-length')).toBe(String(MiB))
      expect(sha(tail.body)).toBe(sha(bytes.subarray(-MiB)))

      const longer = await wire('/owner/b9m.bin/raw', {
        headers: { Range: `bytes=0-${SIZED_BODY_BYTES}` },
      })
      expect(longer.status).toBe(206)
      expect(longer.header('content-range')).toBe(
        `bytes 0-${SIZED_BODY_BYTES}/${bytes.length}`
      )
      expect(longer.header('content-length')).toBeUndefined()
      expect(longer.header('transfer-encoding')).toBe('chunked')
      expect(sha(longer.body)).toBe(
        sha(bytes.subarray(0, SIZED_BODY_BYTES + 1))
      )
      await allReleased()
    })

    it('streams a larger object without a length', async () => {
      // Bun.serve sends a stream without its length; reading a large object
      // into memory first would hold it there.
      mocks.file = fileRow('b9m.bin', 'video/mp4')
      const whole = await wire('/owner/b9m.bin/raw')
      expect(whole.status).toBe(200)
      expect(whole.header('content-length')).toBeUndefined()
      expect(whole.header('transfer-encoding')).toBe('chunked')
      expect(sha(whole.body)).toBe(sha(sized['b9m.bin']))
      expect(sizedBodyBytesHeld()).toBe(0)
    })

    it('answers HEAD with the length without opening the object', async () => {
      mocks.file = fileRow('b8m.bin', 'video/mp4')
      const head = await wire('/owner/b8m.bin/raw', { method: 'HEAD' })
      expect(head.status).toBe(200)
      expect(head.header('content-length')).toBe(String(SIZED_BODY_BYTES))
      expect(head.body.length).toBe(0)
      expect(mocks.opened).toBe(0)
    })

    it('streams instead of waiting when the process holds its budget', async () => {
      const rooms: SizedBodyReservation[] = []
      while (sizedBodyBytesHeld() + SIZED_BODY_BYTES <= SIZED_BODY_BUDGET)
        rooms.push(reserveSizedBody(SIZED_BODY_BYTES)!)
      try {
        mocks.file = fileRow('b2m.bin', 'video/mp4')
        const crowded = await wire('/owner/b2m.bin/raw')
        expect(crowded.status).toBe(200)
        expect(crowded.header('content-length')).toBeUndefined()
        expect(crowded.header('transfer-encoding')).toBe('chunked')
        expect(sha(crowded.body)).toBe(sha(sized['b2m.bin']))
      } finally {
        for (const room of rooms) room.release()
      }
      const roomy = await wire('/owner/b2m.bin/raw')
      expect(roomy.header('content-length')).toBe(String(2 * MiB))
      await allReleased()
    })

    it('counts a body against the budget until the client has it', async () => {
      mocks.file = fileRow('b8m.bin', 'video/mp4')
      const reading = await stalledClient('/owner/b8m.bin/raw')
      const leaving = await stalledClient('/owner/b8m.bin/raw')
      try {
        expect(reading.head).toMatch(/\r\ncontent-length: 8388608$/im)
        // More than the socket buffers hold, so the server is still sending.
        await sleep(300)
        expect(sizedBodyBytesHeld()).toBe(2 * SIZED_BODY_BYTES)
        expect(sha(await reading.finish())).toBe(sha(sized['b8m.bin']))
        await vi.waitFor(
          () => expect(sizedBodyBytesHeld()).toBe(SIZED_BODY_BYTES),
          { timeout: 2000, interval: 25 }
        )
        leaving.leave()
        await allReleased()
      } finally {
        reading.leave()
        leaving.leave()
      }
    })

    it('streams a body storage is slow to send, with every byte', async () => {
      mocks.storage = storage('slow-s3')
      mocks.file = fileRow('b2m.bin', 'video/mp4')
      let counted = 0
      mocks.onCount = async () => {
        counted++
      }
      const started = performance.now()
      const slow = await wire('/owner/b2m.bin/raw')
      expect(performance.now() - started).toBeGreaterThan(1500)
      expect(slow.status).toBe(200)
      expect(slow.header('content-length')).toBeUndefined()
      expect(slow.header('transfer-encoding')).toBe('chunked')
      expect(sha(slow.body)).toBe(sha(sized['b2m.bin']))
      expect(counted).toBe(1)
      await allReleased()
    })

    it('counts a slow body against the budget until the client has it', async () => {
      mocks.storage = storage('slow-s3')
      mocks.file = fileRow('b2m.bin', 'video/mp4')
      const reading = await stalledClient('/owner/b2m.bin/raw')
      try {
        expect(reading.head).toMatch(/\r\ntransfer-encoding: chunked$/im)
        // The bytes read before streaming began are still being sent.
        expect(sizedBodyBytesHeld()).toBe(sized['b2m.bin'].length)
        await reading.finish()
        await allReleased()
      } finally {
        reading.leave()
      }
    })
  })

  it('decides ranges once, so Bun never applies one Flare ignored', async () => {
    const spaced = await wire('/owner/small.bin/raw', {
      headers: { Range: 'bytes = 2 - 5' },
    })
    expect(spaced.status).toBe(206)
    expect(spaced.headers.get('content-range')).toEqual([
      `bytes 2-5/${small.length}`,
    ])
    expect(spaced.headers.get('accept-ranges')).toEqual(['bytes'])

    const several = await wire('/owner/small.bin/raw', {
      headers: { Range: 'bytes=0-1,4-5' },
    })
    expect(several.status).toBe(200)
    expect(several.header('content-length')).toBe(String(small.length))
    expect(several.headers.get('accept-ranges')).toEqual(['bytes'])
  })

  it('answers HEAD with the length GET sends', async () => {
    const head = await wire('/owner/small.bin/raw', { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(head.header('content-length')).toBe(String(small.length))
    expect(head.body.length).toBe(0)

    const page = await wire('/api/no-such-route')
    const pageHead = await wire('/api/no-such-route', { method: 'HEAD' })
    expect(page.status).toBe(404)
    expect(pageHead.status).toBe(404)
    expect(pageHead.header('content-length')).toBe(String(page.body.length))
    expect(Number(pageHead.header('content-length'))).toBeGreaterThan(0)
  })

  it('answers 404 for a file deleted while its view was counted', async () => {
    await writeFile(join(root, 'going.bin'), small)
    mocks.file = fileRow('going.bin')
    mocks.onCount = () => unlink(join(root, 'going.bin'))
    const response = await wire('/owner/going.bin/raw')
    expect(response.status).toBe(404)
  })

  // Root opens a file whatever its mode.
  it.skipIf(process.getuid?.() === 0)(
    'counts nothing for a local file it cannot open',
    async () => {
      const locked = join(root, 'locked.bin')
      await writeFile(locked, small)
      await chmod(locked, 0o000)
      mocks.file = fileRow('locked.bin')
      let counted = 0
      mocks.onCount = async () => {
        counted++
      }
      try {
        const response = await wire('/owner/locked.bin/raw')
        expect(counted).toBe(0)
        expect(response.status).toBe(500)
        // Flare's own answer, not one from Bun's error handler.
        expect(response.header('content-type')).toMatch(/^application\/json/)
      } finally {
        await chmod(locked, 0o600)
      }
    }
  )

  it('never lets Bun name the stored object in Content-Disposition', async () => {
    mocks.file = fileRow('small.bin', 'image/png')
    const thumbnail = await wire('/api/files/file-small.bin/thumbnail')
    expect(thumbnail.status).toBe(200)
    expect(thumbnail.header('content-disposition')).toBeUndefined()
  })

  it('keeps text/plain on text error bodies', async () => {
    const response = await wire('/api/files/file-small.bin/thumbnail?w=abc')
    expect(response.status).toBe(400)
    expect(response.header('content-type')).toBe('text/plain; charset=utf-8')
    expect(response.body.toString()).toBe('w must be a positive whole number')
  })
})

describe.skipIf(!onBun)('pages and JSON on the wire', () => {
  const gzip = { 'Accept-Encoding': 'gzip, deflate, br, zstd' }

  it('sends a page gzipped, with the length of what it sends', async () => {
    const plain = await wire('/api/no-such-route')
    expect(plain.header('content-encoding')).toBeUndefined()
    expect(plain.header('vary')).toBe('Accept-Encoding')

    const page = await wire('/api/no-such-route', { headers: gzip })
    expect(page.status).toBe(404)
    expect(page.header('content-encoding')).toBe('gzip')
    expect(page.header('vary')).toBe('Accept-Encoding')
    expect(page.header('transfer-encoding')).toBeUndefined()
    expect(page.header('content-length')).toBe(String(page.body.length))
    expect(page.body.length).toBeLessThan(plain.body.length / 2)
    expect(sha(gunzipSync(page.body))).toBe(sha(plain.body))

    const head = await wire('/api/no-such-route', {
      method: 'HEAD',
      headers: gzip,
    })
    expect(head.header('content-encoding')).toBeUndefined()
    expect(head.header('content-length')).toBe(String(plain.body.length))
    expect(head.body.length).toBe(0)
  })

  it('sends a JSON answer gzipped', async () => {
    mocks.file = {
      ...fileRow('scan.png', 'image/png'),
      isOcrProcessed: true,
      ocrText: 'Text Flare read from this image. '.repeat(100),
      ocrConfidence: 0.9,
      ocrTagsPendingAt: null,
    }
    const plain = await wire('/api/files/file-scan.png/ocr')
    expect(plain.status).toBe(200)
    const json = await wire('/api/files/file-scan.png/ocr', { headers: gzip })
    expect(json.header('content-encoding')).toBe('gzip')
    expect(json.header('content-length')).toBe(String(json.body.length))
    expect(sha(gunzipSync(json.body))).toBe(sha(plain.body))

    mocks.file = {
      ...mocks.file,
      ocrText: 'Text Flare read from this image. '.repeat(40_000),
    }
    const long = await wire('/api/files/file-scan.png/ocr', { headers: gzip })
    expect(long.status).toBe(200)
    expect(long.body.length).toBeGreaterThan(MAX_COMPRESSED_BYTES)
    expect(long.header('content-encoding')).toBeUndefined()
    expect(long.header('vary')).toBe('Accept-Encoding')
    expect(long.header('content-length')).toBe(String(long.body.length))
  })

  it.each(['local', 's3'] as const)(
    'gzips a whole text file it shows from %s storage',
    async (kind) => {
      mocks.storage = storage(kind)
      const markup = Buffer.from('<p>stored page</p>\n'.repeat(200))
      for (const [name, type] of [
        ['page.html', 'text/html'],
        ['data.json', 'application/json'],
        ['server.log', 'application/octet-stream'],
        ['logo.svg', 'image/svg+xml'],
      ]) {
        await writeFile(join(root, name), markup)
        mocks.file = fileRow(name, type)
        for (const path of [`/owner/${name}/raw`, `/api/files/owner/${name}`]) {
          const packed = await wire(path, { headers: gzip })
          expect(packed.status, path).toBe(200)
          expect(packed.header('content-encoding'), path).toBe('gzip')
          expect(packed.header('vary'), path).toBe('Accept-Encoding')
          expect(packed.header('accept-ranges'), path).toBeUndefined()
          expect(packed.header('content-length'), path).toBe(
            String(packed.body.length)
          )
          expect(packed.body.length, path).toBeLessThan(markup.length / 5)
          expect(sha(gunzipSync(packed.body)), path).toBe(sha(markup))

          const plain = await wire(path)
          expect(plain.header('content-encoding'), path).toBeUndefined()
          expect(plain.header('vary'), path).toBe('Accept-Encoding')
          expect(plain.header('content-length'), path).toBe(
            String(markup.length)
          )
          expect(sha(plain.body), path).toBe(sha(markup))

          const part = await wire(path, {
            headers: { ...gzip, Range: 'bytes=0-1499' },
          })
          expect(part.status, path).toBe(206)
          expect(part.header('content-encoding'), path).toBeUndefined()
          expect(part.header('vary'), path).toBe('Accept-Encoding')
          expect(part.header('content-length'), path).toBe('1500')
          expect(sha(part.body), path).toBe(sha(markup.subarray(0, 1500)))
        }
      }
    }
  )

  it('gzips a local file only within the memory budget', async () => {
    const text = Buffer.from('a line of a log\n'.repeat(100))
    await writeFile(join(root, 'a.log'), text)
    mocks.file = fileRow('a.log', 'text/plain')
    const taken: (SizedBodyReservation | null)[] = []
    while (sizedBodyBytesHeld() < SIZED_BODY_BUDGET)
      taken.push(reserveSizedBody(SIZED_BODY_BYTES))
    const full = await wire('/owner/a.log/raw', { headers: gzip })
    expect(full.header('content-encoding')).toBeUndefined()
    expect(sha(full.body)).toBe(sha(text))
    taken.forEach((room) => room?.release())
    const packed = await wire('/owner/a.log/raw', { headers: gzip })
    expect(packed.header('content-encoding')).toBe('gzip')
    await allReleased()
  })

  it('sends downloads, other files and long text as stored', async () => {
    const text = Buffer.from('a line of a log\n'.repeat(100))
    const long = Buffer.alloc(MAX_COMPRESSED_BYTES + 1, 'x')
    for (const [name, type, bytes, path] of [
      ['a.log', 'text/plain', text, '/api/files/owner/a.log?download=true'],
      ['a.log', 'text/plain', text, '/api/files/file-a.log/download'],
      ['a.png', 'image/png', text, '/owner/a.png/raw'],
      [
        'short.txt',
        'text/plain',
        text.subarray(0, 1023),
        '/owner/short.txt/raw',
      ],
      ['long.txt', 'text/plain', long, '/owner/long.txt/raw'],
    ] as const) {
      await writeFile(join(root, name), bytes)
      mocks.file = fileRow(name, type)
      const whole = await wire(path, { headers: gzip })
      expect(whole.status, path).toBe(200)
      expect(whole.header('content-encoding'), path).toBeUndefined()
      expect(whole.header('content-length'), path).toBe(String(bytes.length))
      expect(whole.header('accept-ranges'), path).toBe('bytes')
      expect(sha(whole.body), path).toBe(sha(bytes))
    }
  })
})

// A client may send several requests on one connection before reading any
// answer (HTTP/1.1 pipelining). Bun 1.4.2 answered none of them once the first
// was answered asynchronously, and closed the connection; Bun 1.5.0 answers
// each in order.
describe.skipIf(!onBun)('pipelined requests', () => {
  it('refuses a Host header that is not a host', async () => {
    for (const host of ['a b', 'x@y', 'a?b', '[::1', 'a:99999', '']) {
      const socket = connect(port, '127.0.0.1')
      socket.write(
        `GET /api/health HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`
      )
      const [answer] = await once(socket, 'data')
      expect(String(answer), host).toMatch(/^HTTP\/1\.1 400 /)
      socket.destroy()
    }
  })

  it('answers every request sent in one write, in order', async () => {
    mocks.file = fileRow('large.bin')
    const result = await pipelined([
      '/api/health',
      '/api/files/owner/large.bin',
      '/api/health',
    ])
    expect(result.answers.map(({ status }) => status)).toEqual([200, 200, 200])
    const [first, download, last] = result.answers
    expect(JSON.parse(first.body.toString())).toMatchObject({
      data: { status: 'ok' },
    })
    expect(download.headers.get('content-length')).toBe(String(large.length))
    expect(sha(download.body)).toBe(sha(large))
    expect(JSON.parse(last.body.toString())).toMatchObject({
      data: { status: 'ok' },
    })
    expect(result.closed).toBe(false)
  }, 10_000)
})
