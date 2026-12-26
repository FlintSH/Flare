import { GET as rawGET } from '@/app/(raw)/[userUrlId]/[filename]/raw/route'
import { once } from 'node:events'
import {
  type IncomingMessage,
  type ServerResponse,
  createServer,
} from 'node:http'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { auditSettled, configureAuditWriter } from '@/lib/audit'
import { S3StorageProvider } from '@/lib/storage/providers/s3'

const state = vi.hoisted(() => ({
  provider: undefined as S3StorageProvider | undefined,
}))

vi.mock('@/lib/auth', () => ({ getAccessSession: async () => null }))
vi.mock('@/lib/database/counts', () => ({ countFile: async () => {} }))
vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    file: {
      findUnique: async () => ({
        id: 'video-1',
        name: 'walkthrough.mp4',
        urlPath: '/flint/walkthrough.mp4',
        path: 'uploads/flint/video-1/walkthrough.mp4',
        mimeType: 'video/mp4',
        userId: 'owner',
        visibility: 'PUBLIC',
        password: null,
      }),
    },
    user: { findUnique: async () => null },
  },
}))
vi.mock('@/lib/storage', () => ({
  getStorageProvider: async () => state.provider,
}))
vi.mock('@/lib/logger', () => {
  const logger = {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  }
  return {
    createLogger: () => logger,
    loggers: new Proxy({}, { get: () => logger }),
  }
})

// 1 MiB fixture: larger than socket buffers so unread responses genuinely stay
// open on the connection until destroyed.
const payload = Buffer.alloc(1024 * 1024, 0x41)
const counts = { head: 0, get: 0, put: 0, activeGet: 0, activeHead: 0 }
let headDelayMs = 0
let stallKey: string | null = null
let checksumStallKey: string | null = null
let brokenErrorKey: string | null = null
let brokenPutKey: string | null = null
let retryAfterKey: string | null = null
/** Answered in chunks, without a length. */
let unsizedKey: string | null = null
const stalledResponses = new Set<ServerResponse>()
let endpoint = ''

const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  const url = req.url ?? ''
  if (req.method === 'HEAD') {
    counts.head++
    counts.activeHead++
    let timer: ReturnType<typeof setTimeout> | undefined
    res.once('close', () => {
      if (timer) clearTimeout(timer)
      counts.activeHead--
    })
    if (retryAfterKey && url.includes(retryAfterKey)) {
      res.writeHead(503, { 'Retry-After': '2' })
      res.end()
      return
    }
    const finish = () => {
      if (res.destroyed || res.writableEnded) return
      res.writeHead(200, {
        'Content-Length': String(payload.length),
        'Content-Type': 'video/mp4',
      })
      res.end()
    }
    if (headDelayMs > 0) timer = setTimeout(finish, headDelayMs)
    else finish()
    return
  }

  if (req.method === 'PUT') {
    counts.put++
    req.resume()
    req.once('end', () => {
      if (brokenPutKey && url.includes(brokenPutKey)) {
        stalledResponses.add(res)
        res.once('close', () => stalledResponses.delete(res))
        res.writeHead(500, { 'Content-Type': 'application/xml' })
        res.write('<?xml version="1.0"?><Error><Code>InternalError')
        return
      }
      res.writeHead(200, { ETag: '"ok-etag"' })
      res.end()
    })
    return
  }

  if (req.method === 'GET') {
    counts.get++
    counts.activeGet++
    res.once('close', () => {
      counts.activeGet--
      stalledResponses.delete(res)
    })

    if (retryAfterKey && url.includes(retryAfterKey)) {
      res.writeHead(503, {
        'Content-Type': 'application/xml',
        'Retry-After': '2',
      })
      res.end(
        '<?xml version="1.0"?><Error><Code>SlowDown</Code><Message>retry</Message></Error>'
      )
      return
    }

    if (brokenErrorKey && url.includes(brokenErrorKey)) {
      stalledResponses.add(res)
      res.writeHead(500, { 'Content-Type': 'application/xml' })
      // Incomplete XML error body that stalls forever.
      res.write('<?xml version="1.0"?><Error><Code>InternalError')
      return
    }

    if (checksumStallKey && url.includes(checksumStallKey)) {
      stalledResponses.add(res)
      res.writeHead(200, {
        'Content-Length': String(payload.length),
        'Content-Type': 'video/mp4',
        // Forces @aws-sdk/client-s3 to wrap response.Body in ChecksumStream.
        'x-amz-checksum-crc32': 'AAAAAA==',
      })
      res.write(payload.subarray(0, 1024))
      return
    }

    if (stallKey && url.includes(stallKey)) {
      stalledResponses.add(res)
      res.writeHead(200, {
        'Content-Length': String(payload.length),
        'Content-Type': 'video/mp4',
      })
      res.write(payload.subarray(0, 1024))
      return
    }

    const rangeHeader = req.headers.range
    if (rangeHeader) {
      const match = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader)
      if (match) {
        const start = Number(match[1])
        if (start >= payload.length) {
          res.writeHead(416, { 'Content-Type': 'application/xml' })
          res.end('<Error><Code>InvalidRange</Code></Error>')
          return
        }
        const end = match[2] ? Number(match[2]) : payload.length - 1
        const slice = payload.subarray(start, end + 1)
        res.writeHead(206, {
          'Content-Type': 'video/mp4',
          'Content-Length': String(slice.length),
          'Content-Range': `bytes ${start}-${end}/${payload.length}`,
        })
        res.end(slice)
        return
      }
    }

    if (unsizedKey && url.includes(unsizedKey)) {
      res.writeHead(200, { 'Content-Type': 'video/mp4' })
      res.write(payload.subarray(0, 1024))
      res.end(payload.subarray(1024))
      return
    }

    res.writeHead(200, {
      'Content-Type': 'video/mp4',
      'Content-Length': String(payload.length),
    })
    res.end(payload)
    return
  }

  res.writeHead(404).end()
})

function makeProvider(
  overrides?: ConstructorParameters<typeof S3StorageProvider>[1]
) {
  return new S3StorageProvider(
    {
      bucket: 'test-bucket',
      region: 'us-east-1',
      accessKeyId: 'public-test-key',
      secretAccessKey: 'public-test-secret',
      endpoint,
      forcePathStyle: true,
    },
    overrides
  )
}

const raw = (init: RequestInit) =>
  rawGET(new Request('https://flare.test/flint/walkthrough.mp4/raw', init), {
    params: Promise.resolve({
      userUrlId: 'flint',
      filename: 'walkthrough.mp4',
    }),
  })

beforeAll(async () => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string')
    throw new Error('No fixture port')
  endpoint = `http://127.0.0.1:${address.port}`
  state.provider = makeProvider()
  configureAuditWriter(async () => {})
})

afterAll(async () => {
  state.provider?.retire()
  for (const res of stalledResponses) res.destroy()
  server.closeAllConnections()
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()))
  })
})

beforeEach(() => {
  state.provider = makeProvider()
  counts.head = 0
  counts.get = 0
  counts.put = 0
  headDelayMs = 0
  stallKey = null
  checksumStallKey = null
  brokenErrorKey = null
  brokenPutKey = null
  retryAfterKey = null
  unsizedKey = null
})

describe('S3 connection pool resilience', () => {
  it('serves 60 HEAD requests without opening a single S3 GetObject stream', async () => {
    for (let i = 0; i < 60; i++) {
      const response = await raw({
        method: 'HEAD',
        headers: i % 2 === 0 ? { range: 'bytes=0-1023' } : {},
      })
      expect(response.status).toBe(i % 2 === 0 ? 206 : 200)
      expect(response.body).toBeNull()
      expect(response.headers.get('content-length')).toBe(
        i % 2 === 0 ? '1024' : String(payload.length)
      )
    }
    expect(counts.get).toBe(0)
    expect(counts.head).toBe(60)
    await auditSettled()
  })

  it('sends a file or a range with a single request to S3', async () => {
    const whole = await raw({})
    expect(whole.status).toBe(200)
    expect(whole.headers.get('content-length')).toBe(String(payload.length))
    expect((await whole.arrayBuffer()).byteLength).toBe(payload.length)

    const part = await raw({ headers: { range: 'bytes=100-199' } })
    expect(part.status).toBe(206)
    expect(part.headers.get('content-range')).toBe(
      `bytes 100-199/${payload.length}`
    )
    expect((await part.arrayBuffer()).byteLength).toBe(100)
    expect(counts).toMatchObject({ head: 0, get: 2 })
    await auditSettled()
  })

  it('asks for the size when S3 has no byte in the range or states no length', async () => {
    const past = await raw({
      headers: { range: `bytes=${payload.length}-` },
    })
    expect(past.status).toBe(416)
    expect(past.headers.get('content-range')).toBe(`bytes */${payload.length}`)
    expect(counts).toMatchObject({ head: 1, get: 1 })

    unsizedKey = 'walkthrough.mp4'
    const whole = await raw({})
    expect(whole.headers.get('content-length')).toBe(String(payload.length))
    expect((await whole.arrayBuffer()).byteLength).toBe(payload.length)
    expect(counts).toMatchObject({ head: 2, get: 3 })
    await vi.waitFor(() => expect(counts.activeGet).toBe(0))
    await auditSettled()
  })

  it('releases sockets well past a tiny 4-socket read pool after cancelled and unread aborted range requests', async () => {
    // Pool has only 4 read sockets: even 4 leaked sockets would wedge every
    // follow-up request until connectionTimeoutMs.
    const small = makeProvider({
      readMaxSockets: 4,
      connectionTimeoutMs: 1000,
    })
    state.provider = small
    try {
      // 20 cancelled range requests (5x the pool size).
      for (let i = 0; i < 20; i++) {
        const response = await raw({ headers: { range: 'bytes=0-' } })
        expect(response.status).toBe(206)
        await response.body?.cancel()
      }

      // 20 unread pre-pipe aborted range requests (5x the pool size).
      for (let i = 0; i < 20; i++) {
        const abort = new AbortController()
        const response = await raw({
          headers: { range: 'bytes=0-' },
          signal: abort.signal,
        })
        expect(response.status).toBe(206)
        abort.abort(new Error('client disconnected before pipe'))
        void response
      }

      await vi.waitFor(() => expect(counts.activeGet).toBe(0))

      const started = Date.now()
      const followUp = await raw({ headers: { range: 'bytes=0-15' } })
      expect(followUp.status).toBe(206)
      expect((await followUp.arrayBuffer()).byteLength).toBe(16)
      expect(Date.now() - started).toBeLessThan(1000)
      await auditSettled()
    } finally {
      small.retire()
    }
  }, 15000)

  it('isolates uploads from a saturated read pool', async () => {
    const small = makeProvider({
      readMaxSockets: 3,
      controlMaxSockets: 2,
      connectionTimeoutMs: 1000,
    })
    const readControllers: AbortController[] = []
    try {
      // Saturate all 3 read sockets with stalled GetObject responses.
      stallKey = 'stalled.mp4'
      for (let i = 0; i < 3; i++) {
        const controller = new AbortController()
        readControllers.push(controller)
        const stream = await small.getFileStream(
          'uploads/stalled.mp4',
          undefined,
          controller.signal
        )
        stream.pause()
      }

      // Even while the read pool (3/3) is completely full, an upload on the
      // isolated control pool completes immediately, including a 6 MiB PUT
      // using Expect: 100-continue on the real pooled agent.
      const started = Date.now()
      await small.uploadFile(
        Buffer.alloc(6 * 1024 * 1024, 0x42),
        'uploads/large-during-storm.bin',
        'application/octet-stream'
      )
      expect(Date.now() - started).toBeLessThan(1500)

      for (const controller of readControllers) controller.abort()
      await vi.waitFor(() => expect(counts.activeGet).toBe(0))
    } finally {
      small.retire()
    }
  }, 15000)

  it.each(['plain', 'checksum-wrapped'])(
    'enforces the socket idle timeout on a stalled %s S3 body',
    async (body) => {
      const fastTimeout = makeProvider({ socketTimeoutMs: 120 })
      if (body === 'plain') stallKey = 'stall.mp4'
      else checksumStallKey = 'stall.mp4'
      try {
        const stream = await fastTimeout.getFileStream('uploads/stall.mp4')
        // The SDK wraps a body with a checksum in a stream without a socket.
        if (body !== 'plain')
          expect(
            (stream as unknown as { socket?: unknown }).socket
          ).toBeUndefined()
        const consume = async () => {
          for await (const chunk of stream) void chunk
        }
        await expect(consume()).rejects.toThrow(/timed out/i)
        await vi.waitFor(() => expect(counts.activeGet).toBe(0))
      } finally {
        fastTimeout.retire()
      }
    }
  )

  it('enforces readTotalTimeoutMs when S3 returns a stalled incomplete XML error body', async () => {
    brokenErrorKey = 'incomplete-error.mp4'
    const shortTotal = makeProvider({
      readHeadersTimeoutMs: 10_000,
      readTotalTimeoutMs: 180,
    })
    try {
      await expect(
        shortTotal.getFileStream('uploads/incomplete-error.mp4')
      ).rejects.toThrow(/timed out/i)
    } finally {
      shortTotal.retire()
    }
  })

  it('stops a HeadObject request whose caller leaves', async () => {
    headDelayMs = 5_000
    const abort = new AbortController()
    const size = state.provider!.getFileSize('uploads/hot.mp4', abort.signal)
    await vi.waitFor(() => expect(counts.activeHead).toBe(1))
    abort.abort(new Error('caller left'))
    await expect(size).rejects.toThrow('caller left')
    await vi.waitFor(() => expect(counts.activeHead).toBe(0))
  })

  it('recovers a one-socket control pool when PUT receives fast 500 headers with a stalled XML error body', async () => {
    brokenPutKey = 'stalled-put-error.bin'
    const singleSocketControl = makeProvider({
      controlMaxSockets: 1,
      controlRequestTimeoutMs: 10_000,
      socketTimeoutMs: 100,
    })
    try {
      const started = Date.now()
      await expect(
        singleSocketControl.uploadFile(
          Buffer.from('hello'),
          'uploads/stalled-put-error.bin',
          'text/plain'
        )
      ).rejects.toThrow(/timed out/i)
      expect(Date.now() - started).toBeLessThan(3000)

      // The single control socket must be freed so subsequent uploads succeed.
      brokenPutKey = null
      await singleSocketControl.uploadFile(
        Buffer.from('recovered'),
        'uploads/recovered.bin',
        'text/plain'
      )
    } finally {
      singleSocketControl.retire()
    }
  }, 10000)

  it('interrupts retry backoff at readTotalTimeoutMs and headTotalTimeoutMs and answers 500 (never 204) on metadata timeout', async () => {
    retryAfterKey = 'retry-backoff.mp4'
    const timeouts = {
      readHeadersTimeoutMs: 10_000,
      readTotalTimeoutMs: 160,
      headTimeoutMs: 10_000,
      headTotalTimeoutMs: 160,
    }
    const shortTotal = makeProvider(timeouts)
    // The first client still waits after its 503 and would ask nothing.
    const stalled = makeProvider(timeouts)
    state.provider = stalled
    try {
      const readStart = Date.now()
      await expect(
        shortTotal.getFileStream('uploads/retry-backoff.mp4')
      ).rejects.toMatchObject({ name: 'TimeoutError' })
      expect(Date.now() - readStart).toBeLessThan(800)

      const headStart = Date.now()
      await expect(
        shortTotal.getFileSize('uploads/retry-backoff.mp4')
      ).rejects.toMatchObject({ name: 'TimeoutError' })
      expect(Date.now() - headStart).toBeLessThan(800)

      // A stalled S3 request must answer 500 on both GET and HEAD, never 204.
      retryAfterKey = null
      brokenErrorKey = 'walkthrough.mp4'
      headDelayMs = 1_000
      for (const method of ['GET', 'HEAD'] as const) {
        const asked = counts.get + counts.head
        const response = await raw({ method })
        expect(response.status).toBe(500)
        expect(counts.get + counts.head).toBe(asked + 1)
      }
      await auditSettled()
    } finally {
      shortTotal.retire()
      stalled.retire()
    }
  }, 10000)

  it('closes sockets freed after retire() instead of retaining keep-alive connections', async () => {
    headDelayMs = 300
    const retiring = makeProvider()
    const inFlight = retiring.getFileSize('uploads/retire-check.mp4')
    await vi.waitFor(() => expect(counts.activeHead).toBe(1))

    retiring.retire()
    expect(await inFlight).toBe(payload.length)

    // Allow the 'end'/'free' turn to settle; retired agents must hold zero idle sockets.
    await new Promise((resolve) => setTimeout(resolve, 30))
    const agents = (
      retiring as unknown as {
        agents: Array<{ freeSockets: Record<string, unknown[] | undefined> }>
      }
    ).agents
    for (const agent of agents) {
      const freeCount = Object.values(agent.freeSockets).reduce(
        (sum, list) => sum + (list?.length ?? 0),
        0
      )
      expect(freeCount).toBe(0)
    }
  })
})
