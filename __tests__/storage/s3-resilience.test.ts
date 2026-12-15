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
const counts = { head: 0, get: 0, put: 0, activeGet: 0, activeHead: 0 }
let headDelayMs = 0
let stallKey: string | null = null
let brokenErrorKey: string | null = null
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

    if (brokenErrorKey && url.includes(brokenErrorKey)) {
      stalledResponses.add(res)
      res.writeHead(500, { 'Content-Type': 'application/xml' })
      // Incomplete XML error body that stalls forever.
      res.write('<?xml version="1.0"?><Error><Code>InternalError')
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
  brokenErrorKey = null
})

describe('S3 connection pool resilience', () => {
  it('configures isolated read, metadata, and write pools with strict timeouts', () => {
    expect(S3_CLIENT_LIMITS.readMaxSockets).toBeGreaterThanOrEqual(512)
    expect(S3_CLIENT_LIMITS.metaMaxSockets).toBeGreaterThanOrEqual(128)
    expect(S3_CLIENT_LIMITS.controlMaxSockets).toBeGreaterThanOrEqual(256)
    expect(S3_CLIENT_LIMITS.readConnectionTimeoutMs).toBeLessThanOrEqual(15_000)
    expect(S3_CLIENT_LIMITS.readTotalTimeoutMs).toBeGreaterThan(
      S3_CLIENT_LIMITS.readHeadersTimeoutMs
    )
    expect(S3_CLIENT_LIMITS.bodyIdleTimeoutMs).toBeGreaterThan(0)
    expect(S3_CLIENT_LIMITS.socketWarningTimeoutMs).toBeLessThanOrEqual(10_000)
  })

  it('serves 60 HEAD requests without opening a single S3 GetObject stream', async () => {
    for (let i = 0; i < 60; i++) {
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
    expect(counts.head).toBe(60)
    await auditSettled()
  })

  it('releases sockets well past a tiny 4-socket read pool after cancelled and unread aborted range requests', async () => {
    // Pool has only 4 read sockets: even 4 leaked sockets would wedge every
    // follow-up request until readConnectionTimeoutMs.
    const small = makeProvider({
      readMaxSockets: 4,
      readMaxFreeSockets: 2,
      readConnectionTimeoutMs: 1000,
    })
    state.provider = small
    try {
      // 20 cancelled range requests (5x the pool size).
      for (let i = 0; i < 20; i++) {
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

      // 20 unread pre-pipe aborted range requests (5x the pool size).
      for (let i = 0; i < 20; i++) {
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

      await vi.waitFor(() => expect(counts.activeGet).toBe(0))

      const started = Date.now()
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
      expect(Date.now() - started).toBeLessThan(1000)
      await auditSettled()
    } finally {
      small.retire()
    }
  }, 15000)

  it('isolates uploads from saturated read AND metadata pools across three bulkheads', async () => {
    const small = makeProvider({
      readMaxSockets: 3,
      metaMaxSockets: 2,
      controlMaxSockets: 2,
      readConnectionTimeoutMs: 1000,
      metaConnectionTimeoutMs: 1000,
      controlConnectionTimeoutMs: 1000,
    })
    const readControllers: AbortController[] = []
    const headControllers: AbortController[] = []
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

      // Saturate all 2 metadata sockets with slow distinct-key HeadObjects.
      headDelayMs = 400
      const pendingHeads = ['a', 'b'].map((key) => {
        const controller = new AbortController()
        headControllers.push(controller)
        return small
          .getFileSize(`uploads/distinct-${key}.bin`, controller.signal)
          .catch(() => 0)
      })
      await vi.waitFor(() => expect(counts.activeHead).toBe(2))

      // Even while BOTH read (3/3) and metadata (2/2) pools are completely full,
      // an upload on the isolated control pool completes immediately, including a
      // 6 MiB PUT using Expect: 100-continue on the real pooled agent.
      const started = Date.now()
      await small.uploadFile(
        Buffer.alloc(6 * 1024 * 1024, 0x42),
        'uploads/large-during-storm.bin',
        'application/octet-stream'
      )
      expect(Date.now() - started).toBeLessThan(1500)

      for (const controller of readControllers) controller.abort()
      for (const controller of headControllers) controller.abort()
      await Promise.all(pendingHeads)
      await vi.waitFor(() => expect(counts.activeGet).toBe(0))
    } finally {
      small.retire()
    }
  }, 15000)

  it('enforces an immediate socket idle timeout on fast-header stalled S3 bodies', async () => {
    stallKey = 'fast-stall.mp4'
    // Headers arrive in < 10ms (well under Smithy's 3s deferral), yet our
    // direct socket timeout must still terminate the stalled body promptly.
    const fastTimeout = makeProvider({ bodyIdleTimeoutMs: 120 })
    try {
      const stream = await fastTimeout.getFileStream('uploads/fast-stall.mp4')
      const started = Date.now()
      const consume = async () => {
        for await (const chunk of stream) void chunk
      }
      await expect(consume()).rejects.toThrow(/timed out/i)
      expect(Date.now() - started).toBeLessThan(2000)
      await vi.waitFor(() => expect(counts.activeGet).toBe(0))
    } finally {
      fastTimeout.retire()
    }
  })

  it('enforces readTotalTimeoutMs when S3 returns a stalled incomplete XML error body', async () => {
    brokenErrorKey = 'incomplete-error.mp4'
    const shortTotal = makeProvider({
      readHeadersTimeoutMs: 10_000,
      readTotalTimeoutMs: 180,
    })
    try {
      const started = Date.now()
      await expect(
        shortTotal.getFileStream('uploads/incomplete-error.mp4')
      ).rejects.toThrow(/timed out/i)
      expect(Date.now() - started).toBeLessThan(2000)
    } finally {
      shortTotal.retire()
    }
  })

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
