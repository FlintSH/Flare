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
import { S3StorageProvider, S3_CLIENT_LIMITS } from '@/lib/storage/providers/s3'

const state = vi.hoisted(() => ({
  provider: undefined as S3StorageProvider | undefined,
}))

vi.mock('@/lib/auth', () => ({ getAccessSession: async () => null }))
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
      update: async () => ({}),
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
    getChildLogger: () => logger,
  }
  return { loggers: new Proxy({}, { get: () => logger }) }
})

// 1 MiB fixture: larger than socket buffers so unread responses genuinely stay
// open on the connection until destroyed.
const payload = Buffer.alloc(1024 * 1024, 0x41)
const counts = { head: 0, get: 0, put: 0, activeGet: 0 }
let headDelayMs = 0
let stallKey: string | null = null
const stalledResponses = new Set<ServerResponse>()

const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  const url = req.url ?? ''
  if (req.method === 'HEAD') {
    counts.head++
    const finish = () => {
      res.writeHead(200, {
        'Content-Length': String(payload.length),
        'Content-Type': 'video/mp4',
      })
      res.end()
    }
    if (headDelayMs > 0) setTimeout(finish, headDelayMs)
    else finish()
    return
  }

  if (req.method === 'PUT') {
    counts.put++
    req.resume()
    req.once('end', () => {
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

    res.writeHead(200, {
      'Content-Type': 'video/mp4',
      'Content-Length': String(payload.length),
    })
    res.end(payload)
    return
  }

  res.writeHead(404).end()
})

beforeAll(async () => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string')
    throw new Error('No fixture port')
  state.provider = new S3StorageProvider({
    bucket: 'test-bucket',
    region: 'us-east-1',
    accessKeyId: 'public-test-key',
    secretAccessKey: 'public-test-secret',
    endpoint: `http://127.0.0.1:${address.port}`,
    forcePathStyle: true,
  })
  configureAuditWriter(async () => {})
})

afterAll(async () => {
  for (const res of stalledResponses) res.destroy()
  server.closeAllConnections()
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()))
  })
})

beforeEach(() => {
  counts.head = 0
  counts.get = 0
  counts.put = 0
  headDelayMs = 0
  stallKey = null
})

describe('S3 connection pool resilience', () => {
  it('configures isolated, high-capacity read and control pools with strict timeouts', () => {
    expect(S3_CLIENT_LIMITS.readMaxSockets).toBeGreaterThanOrEqual(512)
    expect(S3_CLIENT_LIMITS.controlMaxSockets).toBeGreaterThanOrEqual(256)
    expect(S3_CLIENT_LIMITS.readConnectionTimeoutMs).toBeLessThanOrEqual(15_000)
    expect(S3_CLIENT_LIMITS.socketTimeoutMs).toBeGreaterThan(0)
    expect(S3_CLIENT_LIMITS.socketWarningTimeoutMs).toBeLessThanOrEqual(10_000)
  })

  it('serves 120 HEAD requests without opening a single S3 GetObject stream', async () => {
    for (let i = 0; i < 120; i++) {
      const response = await rawGET(
        new Request('https://flare.test/flint/walkthrough.mp4/raw', {
          method: 'HEAD',
          headers: i % 2 === 0 ? { range: 'bytes=0-1023' } : {},
        }),
        {
          params: Promise.resolve({
            userUrlId: 'flint',
            filename: 'walkthrough.mp4',
          }),
        }
      )
      expect(response.status).toBe(i % 2 === 0 ? 206 : 200)
      expect(response.body).toBeNull()
      expect(response.headers.get('content-length')).toBe(
        i % 2 === 0 ? '1024' : String(payload.length)
      )
    }
    expect(counts.get).toBe(0)
    expect(counts.head).toBe(120)
    await auditSettled()
  })

  it('releases S3 sockets after 120 cancelled range requests and unread aborted responses', async () => {
    // 60 range requests whose response bodies are explicitly cancelled mid-stream.
    for (let i = 0; i < 60; i++) {
      const response = await rawGET(
        new Request('https://flare.test/flint/walkthrough.mp4/raw', {
          headers: { range: 'bytes=0-' },
        }),
        {
          params: Promise.resolve({
            userUrlId: 'flint',
            filename: 'walkthrough.mp4',
          }),
        }
      )
      expect(response.status).toBe(206)
      await response.body?.cancel()
    }

    // 60 range requests whose clients disconnect before anything reads response.body
    // (the exact condition where Next.js pipeToNodeResponse skips piping).
    for (let i = 0; i < 60; i++) {
      const abort = new AbortController()
      const response = await rawGET(
        new Request('https://flare.test/flint/walkthrough.mp4/raw', {
          headers: { range: 'bytes=0-' },
          signal: abort.signal,
        }),
        {
          params: Promise.resolve({
            userUrlId: 'flint',
            filename: 'walkthrough.mp4',
          }),
        }
      )
      expect(response.status).toBe(206)
      abort.abort(new Error('client disconnected before pipe'))
      void response
    }

    await new Promise((resolve) => setTimeout(resolve, 50))

    // Subsequent metadata, read, and upload operations all complete immediately.
    const started = Date.now()
    const size = await state.provider!.getFileSize(
      'uploads/flint/video-1/walkthrough.mp4'
    )
    expect(size).toBe(payload.length)
    await state.provider!.uploadFile(
      Buffer.from('fresh upload'),
      'uploads/flint/fresh.txt',
      'text/plain'
    )
    const followUp = await rawGET(
      new Request('https://flare.test/flint/walkthrough.mp4/raw', {
        headers: { range: 'bytes=0-15' },
      }),
      {
        params: Promise.resolve({
          userUrlId: 'flint',
          filename: 'walkthrough.mp4',
        }),
      }
    )
    expect(followUp.status).toBe(206)
    expect((await followUp.arrayBuffer()).byteLength).toBe(16)
    expect(Date.now() - started).toBeLessThan(2000)
    await auditSettled()
  }, 15000)

  it('keeps uploads and metadata responsive while streaming reads are stalled on the read pool', async () => {
    stallKey = 'stalled.mp4'
    const controllers: AbortController[] = []
    const streams = []
    for (let i = 0; i < 65; i++) {
      const controller = new AbortController()
      controllers.push(controller)
      const stream = await state.provider!.getFileStream(
        'uploads/stalled.mp4',
        undefined,
        controller.signal
      )
      stream.pause()
      streams.push(stream)
    }

    // Even with 65 stalled GetObject streams (above the old 50-socket pool),
    // uploads and HeadObject use the isolated control pool and finish fast.
    const started = Date.now()
    await Promise.all([
      state.provider!.uploadFile(
        Buffer.from('upload during read load'),
        'uploads/concurrent-upload.bin',
        'application/octet-stream'
      ),
      state.provider!.getFileSize('uploads/stalled.mp4'),
    ])
    expect(Date.now() - started).toBeLessThan(2000)

    for (const controller of controllers) controller.abort(new Error('done'))
    await vi.waitFor(() => expect(counts.activeGet).toBe(0))
  }, 15000)

  it('coalesces concurrent HeadObject requests for the same key and honors caller aborts', async () => {
    headDelayMs = 40
    const abortOne = new AbortController()

    const results = Promise.allSettled([
      state.provider!.getFileSize('uploads/hot-video.mp4', abortOne.signal),
      ...Array.from({ length: 24 }, () =>
        state.provider!.getFileSize('uploads/hot-video.mp4')
      ),
    ])
    abortOne.abort(new Error('one caller left'))

    const settled = await results
    expect(settled[0].status).toBe('rejected')
    for (const item of settled.slice(1)) {
      expect(item).toEqual({ status: 'fulfilled', value: payload.length })
    }
    expect(counts.head).toBe(1)

    // After the in-flight request completes, a new lookup hits S3 fresh.
    headDelayMs = 0
    expect(await state.provider!.getFileSize('uploads/hot-video.mp4')).toBe(
      payload.length
    )
    expect(counts.head).toBe(2)
  })
})
