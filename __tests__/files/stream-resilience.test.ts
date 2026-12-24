import { GET as rawGET } from '@/app/(raw)/[userUrlId]/[filename]/raw/route'
import { GET as avatarGET } from '@/app/api/avatars/[filename]/route'
import { GET as contentGET } from '@/app/api/files/[...path]/route'
import { GET as downloadGET } from '@/app/api/files/[id]/download/route'
import { GET as thumbnailGET } from '@/app/api/files/[id]/thumbnail/route'
import { createReadStream } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { rejectOnAbort } from '@/lib/archives/stream-slice'
import { auditRequest, auditSettled, configureAuditWriter } from '@/lib/audit'
import { serveFile } from '@/lib/files/delivery'
import {
  FILE_STREAM_LIMITS,
  acquireFileStreamSlot,
  admitFileRequest,
  busyStreamResponse,
  normalizeRequesterIp,
  openGuardedStreamResponse,
  readBoundedStream,
  toGuardedWebStream,
  withFileAdmission,
} from '@/lib/files/stream-guard'
import { parseSingleFileUpload } from '@/lib/files/streaming-upload'
import {
  requestPermissions,
  requiredApiScope,
} from '@/lib/integrations/bearer-routes'
import type { StorageProvider } from '@/lib/storage'

const mocks = vi.hoisted(() => ({
  findFile: vi.fn(),
  findOwner: vi.fn(),
  update: vi.fn(),
  getFileSize: vi.fn(),
  getFileStream: vi.fn(),
  getPublicUrl: vi.fn(),
  getDownloadUrl: vi.fn(),
  findAvatar: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({ getAccessSession: async () => null }))
vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    file: { findUnique: mocks.findFile, update: mocks.update },
    user: { findUnique: mocks.findOwner },
  },
}))
vi.mock('@/lib/storage', () => ({
  getStorageProvider: async () => ({
    kind: 's3',
    getFileSize: mocks.getFileSize,
    getFileStream: mocks.getFileStream,
    getPublicUrl: mocks.getPublicUrl,
    getDownloadUrl: mocks.getDownloadUrl,
  }),
}))
vi.mock('@/lib/storage/target-provider', () => ({
  StorageTargetChangedError: class extends Error {},
  getStorageProviderForTarget: async () => ({
    kind: 'local',
    getFileSize: mocks.getFileSize,
    getFileStream: mocks.getFileStream,
    getPublicUrl: mocks.getPublicUrl,
  }),
}))
vi.mock('@/lib/users/avatar', () => ({
  findAvatar: mocks.findAvatar,
}))
vi.mock('@/lib/logger', () => {
  const logger = {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  }
  return { loggers: new Proxy({}, { get: () => logger }) }
})

const fixture = {
  id: 'hot-file',
  name: 'demo.png',
  urlPath: '/flint/demo.png',
  path: 'uploads/flint/hot-file/demo.png',
  mimeType: 'image/png',
  userId: 'owner',
  visibility: 'PUBLIC' as const,
  password: null,
  size: 0.01,
}
const sampleBytes = Buffer.from('0123456789abcdef')

beforeEach(() => {
  vi.resetAllMocks()
  configureAuditWriter(async () => {})
  mocks.findFile.mockResolvedValue(fixture)
  mocks.findOwner.mockResolvedValue(null)
  mocks.update.mockResolvedValue({})
  mocks.getFileSize.mockResolvedValue(sampleBytes.length)
  mocks.getPublicUrl.mockResolvedValue(null)
  mocks.getDownloadUrl.mockResolvedValue(null)
  mocks.getFileStream.mockImplementation(
    async (_path: string, range?: { start?: number; end?: number }) =>
      Readable.from([
        range
          ? sampleBytes.subarray(
              range.start ?? 0,
              range.end !== undefined ? range.end + 1 : undefined
            )
          : sampleBytes,
      ])
  )
  mocks.findAvatar.mockResolvedValue({
    path: 'uploads/avatars/owner.jpg',
    recorded: false,
    target: null,
  })
})

afterEach(auditSettled)

describe('guarded web stream and bounded reader lifecycle', () => {
  it('delivers every chunk to a delayed reader without dropping bytes', async () => {
    let closed = 0
    const body = Readable.from([
      Buffer.from('chunk-1-'),
      Buffer.from('chunk-2-'),
      Buffer.from('chunk-3'),
    ])
    body.pause()
    const web = toGuardedWebStream(body, { onClose: () => closed++ })
    await nextTurn()
    expect(await new Response(web).text()).toBe('chunk-1-chunk-2-chunk-3')
    await nextTurn()
    expect(closed).toBe(1)
  })

  it('destroys an unread stream after the idle timeout and releases its slot once', async () => {
    let closed = 0
    const body = new Readable({ read() {} })
    body.pause()
    const web = toGuardedWebStream(body, {
      idleMs: 30,
      onClose: () => closed++,
    })
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(body.destroyed).toBe(true)
    expect(closed).toBe(1)
    void web
  })

  it('destroys a stalled mid-stream storage body and fails the reader', async () => {
    let closed = 0
    let sentFirst = false
    const body = new Readable({
      read() {
        if (!sentFirst) {
          sentFirst = true
          this.push(Buffer.from('partial'))
        }
      },
    })
    body.pause()
    const web = toGuardedWebStream(body, {
      idleMs: 35,
      onClose: () => closed++,
    })
    await expect(new Response(web).text()).rejects.toThrow(
      'Storage stream timed out while idle'
    )
    expect(body.destroyed).toBe(true)
    expect(closed).toBe(1)
  })

  it('closes a trickle stream that falls below minimum throughput', async () => {
    let closed = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const body = new Readable({
      read() {
        timer = setTimeout(() => {
          if (!this.destroyed) this.push(Buffer.from('a'))
        }, 18)
      },
      destroy(error, cb) {
        if (timer) clearTimeout(timer)
        cb(error)
      },
    })
    body.pause()
    const web = toGuardedWebStream(body, {
      idleMs: 55,
      minBytesPerSecond: 1024,
      onClose: () => closed++,
    })
    await expect(new Response(web).text()).rejects.toThrow(/minimum throughput/)
    expect(body.destroyed).toBe(true)
    expect(closed).toBe(1)
  })

  it('destroys a stream immediately when a paused client stops pulling', async () => {
    let closed = 0
    const body = new Readable({
      read() {
        this.push(Buffer.alloc(32, 0x61))
      },
    })
    body.pause()
    const web = toGuardedWebStream(body, {
      idleMs: 35,
      onClose: () => closed++,
    })
    const reader = web.getReader()
    const first = await reader.read()
    expect(first.done).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(body.destroyed).toBe(true)
    expect(closed).toBe(1)
  })

  it('destroys an unread stream immediately when the request signal aborts', async () => {
    let closed = 0
    const abort = new AbortController()
    const body = new Readable({ read() {} })
    body.pause()
    const web = toGuardedWebStream(body, {
      signal: abort.signal,
      onClose: () => closed++,
    })
    abort.abort(new Error('client left'))
    await nextTurn()
    expect(body.destroyed).toBe(true)
    expect(closed).toBe(1)
    void web
  })

  it('fails readBoundedStream when a storage body stalls mid-read and destroys it', async () => {
    let sent = false
    const stream = new Readable({
      read() {
        if (!sent) {
          sent = true
          this.push(Buffer.from('head'))
        }
      },
    })
    await expect(readBoundedStream(stream, { idleMs: 35 })).rejects.toThrow(
      /timed out/i
    )
    expect(stream.destroyed).toBe(true)
  })
})

describe('requester normalization, concurrency gate, and overload auditing', () => {
  it('groups IPv6 clients by /64 prefix while keeping IPv4 and IPv4-mapped addresses distinct', () => {
    expect(normalizeRequesterIp('2001:db8:abcd:1::1')).toBe(
      '2001:0db8:abcd:0001::/64'
    )
    expect(normalizeRequesterIp('2001:0db8:abcd:0001:ffff:1234::9')).toBe(
      '2001:0db8:abcd:0001::/64'
    )
    expect(normalizeRequesterIp('::ffff:198.51.100.5')).toBe('198.51.100.5')
    expect(normalizeRequesterIp('198.51.100.5')).toBe('198.51.100.5')
    expect(normalizeRequesterIp(null)).toBeNull()
  })

  it('isolates a noisy requester and lets other requesters bypass its queued backlog', async () => {
    const limits = {
      total: 3,
      perRequester: 2,
      maxWaiting: 4,
      perRequesterWaiting: 2,
      queueWaitMs: 500,
    }
    const noisy = 'ip:198.51.100.1'
    const other = 'ip:198.51.100.2'

    const r1 = await acquireFileStreamSlot(noisy, undefined, limits)
    const r2 = await acquireFileStreamSlot(noisy, undefined, limits)
    const o1 = await acquireFileStreamSlot(other, undefined, limits)
    expect(typeof r1).toBe('function')
    expect(typeof r2).toBe('function')
    expect(typeof o1).toBe('function')

    const noisyWait1 = acquireFileStreamSlot(noisy, undefined, limits)
    const noisyWait2 = acquireFileStreamSlot(noisy, undefined, limits)
    expect(await acquireFileStreamSlot(noisy, undefined, limits)).toBe('busy')

    const otherWait = acquireFileStreamSlot(other, undefined, limits)
    ;(o1 as () => void)()
    const o2 = await otherWait
    expect(typeof o2).toBe('function')
    ;(r1 as () => void)()
    ;(r2 as () => void)()
    const nw1 = await noisyWait1
    const nw2 = await noisyWait2
    ;(o2 as () => void)()
    ;(nw1 as () => void)()
    ;(nw2 as () => void)()
  })

  it('survives a 2,000-request burst across 20 users with bounded concurrency and zero leaks', async () => {
    const limits = {
      total: 16,
      perRequester: 4,
      maxWaiting: 32,
      perRequesterWaiting: 4,
      queueWaitMs: 200,
    }
    let active = 0
    let maxActive = 0
    let served = 0
    let shed = 0

    await Promise.all(
      Array.from({ length: 2_000 }, async (_, index) => {
        const requester = `user:u-${index % 20}`
        const slot = await acquireFileStreamSlot(requester, undefined, limits)
        if (slot === 'busy') {
          shed++
          return
        }
        if (slot === 'aborted') return
        active++
        maxActive = Math.max(maxActive, active)
        try {
          await new Promise((resolve) => setTimeout(resolve, 2))
          served++
        } finally {
          active--
          slot()
        }
      })
    )

    expect(maxActive).toBeLessThanOrEqual(limits.total)
    expect(served).toBeGreaterThan(0)
    expect(shed).toBeGreaterThan(0)
    expect(active).toBe(0)

    const after = await acquireFileStreamSlot('user:u-0', undefined, limits)
    expect(typeof after).toBe('function')
    ;(after as () => void)()
  })

  it('never executes synchronous DB audit inserts for 3,000 shed 503 responses and summarizes overflow', async () => {
    let unblockFirst: (() => void) | undefined
    const written: Array<Record<string, unknown>> = []
    let singleWrites = 0
    let batchWrites = 0

    const writeOne = vi.fn(async (event: Record<string, unknown>) => {
      singleWrites++
      written.push(event)
    })
    const writeMany = vi.fn(async (batch: Array<Record<string, unknown>>) => {
      batchWrites++
      if (batchWrites === 1) {
        await new Promise<void>((resolve) => {
          unblockFirst = resolve
        })
      }
      written.push(...batch)
    })
    configureAuditWriter(writeOne, writeMany)

    try {
      // Submit 3,000 capacity-shed responses while the DB audit writer is blocked.
      // Every single response must return immediately without waiting on Postgres,
      // and healthy reads must keep using the deferred queue rather than falling
      // back to synchronous single-row inserts.
      const responses = await Promise.all(
        Array.from({ length: 3_000 }, () =>
          auditRequest(
            new Request('https://flare.test/flint/demo.png/raw'),
            { route: '/[userUrlId]/[filename]/raw', action: 'file.read' },
            async () => busyStreamResponse()
          )
        )
      )
      expect(responses).toHaveLength(3_000)
      expect(responses.every((res) => res.status === 503)).toBe(true)
      expect(singleWrites).toBe(0)

      const healthy = await auditRequest(
        new Request('https://flare.test/flint/demo.png/raw'),
        { route: '/[userUrlId]/[filename]/raw', action: 'file.read' },
        async () => new Response('ok')
      )
      expect(healthy.status).toBe(200)
      expect(singleWrites).toBe(0)

      await nextTurn()
      expect(batchWrites).toBe(1)
      expect(singleWrites).toBe(0)

      unblockFirst?.()
      unblockFirst = undefined
      await auditSettled()

      // First 500 overload events + 1 healthy read queued in batches (500 + 1);
      // remaining 2,500 shed events summarized without blocking healthy reads.
      expect(batchWrites).toBe(1)
      expect(singleWrites).toBe(2)
      expect(written[written.length - 1]).toMatchObject({
        action: 'system.overload_audit_summarized',
        category: 'system',
        status: 503,
        details: { omitted: 2_500 },
      })
    } finally {
      unblockFirst?.()
    }
  })
})

describe('file delivery, admission, and upload disconnect resilience', () => {
  it('sheds excess requests before database or storage lookups when Stage A admission is saturated', async () => {
    const ip = '198.51.100.88'
    const held: (() => void)[] = []
    try {
      for (let i = 0; i < FILE_STREAM_LIMITS.perIpInFlight; i++) {
        const release = admitFileRequest(
          new Request('https://flare.test/flint/demo.png/raw', {
            headers: { 'x-real-ip': ip },
          })
        )
        expect(typeof release).toBe('function')
        held.push(release as () => void)
      }

      const raw = await rawGET(
        new Request('https://flare.test/flint/demo.png/raw', {
          headers: { 'x-real-ip': ip },
        }),
        {
          params: Promise.resolve({ userUrlId: 'flint', filename: 'demo.png' }),
        }
      )
      expect(raw.status).toBe(503)
      expect(raw.headers.get('retry-after')).toBe('1')

      const dl = await downloadGET(
        new Request('https://flare.test/api/files/hot-file/download', {
          headers: { 'x-real-ip': ip },
        }),
        { params: Promise.resolve({ id: 'hot-file' }) }
      )
      expect(dl.status).toBe(503)

      // Zero DB or storage work ran for the shed requests.
      expect(mocks.findFile).not.toHaveBeenCalled()
      expect(mocks.getFileSize).not.toHaveBeenCalled()
      expect(mocks.getFileStream).not.toHaveBeenCalled()
      expect(mocks.update).not.toHaveBeenCalled()
    } finally {
      for (const release of held) release()
    }
  })

  it('answers HEAD on raw, content, thumbnail, and avatar routes without calling getFileStream and preserves Content-Length', async () => {
    const raw = await rawGET(
      new Request('https://flare.test/flint/demo.png/raw', { method: 'HEAD' }),
      { params: Promise.resolve({ userUrlId: 'flint', filename: 'demo.png' }) }
    )
    expect(raw.status).toBe(200)
    expect(raw.body).toBeNull()
    expect(raw.headers.get('content-length')).toBe(String(sampleBytes.length))

    const content = await contentGET(
      new Request('https://flare.test/api/files/flint/demo.png', {
        method: 'HEAD',
        headers: { range: 'bytes=0-3' },
      }),
      { params: Promise.resolve({ path: ['flint', 'demo.png'] }) }
    )
    expect(content.status).toBe(206)
    expect(content.body).toBeNull()
    expect(content.headers.get('content-range')).toBe(
      `bytes 0-3/${sampleBytes.length}`
    )

    const thumb = await thumbnailGET(
      new Request('https://flare.test/api/files/hot-file/thumbnail', {
        method: 'HEAD',
      }),
      { params: Promise.resolve({ id: 'hot-file' }) }
    )
    expect(thumb.status).toBe(200)
    expect(thumb.body).toBeNull()
    expect(thumb.headers.get('content-length')).toBe(String(sampleBytes.length))

    const avatar = await avatarGET(
      new Request('https://flare.test/api/avatars/owner.jpg', {
        method: 'HEAD',
      }),
      { params: Promise.resolve({ filename: 'owner.jpg' }) }
    )
    expect(avatar.status).toBe(200)
    expect(avatar.body).toBeNull()
    expect(avatar.headers.get('content-length')).toBe(
      String(sampleBytes.length)
    )

    expect(mocks.getFileStream).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('bounds counter preparation wait and frees stream slots on DB hang or early stream close', async () => {
    let openedStream: Readable | undefined
    mocks.getFileStream.mockImplementationOnce(async () => {
      openedStream = new Readable({ read() {} })
      return openedStream
    })
    let releaseDb!: () => void
    mocks.update.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseDb = () => resolve({})
        })
    )

    // DB update hangs longer than prepareTimeoutMs (50ms): serveFile must reject,
    // destroy the stream, and release its stream slot without waiting on DB.
    const started = Date.now()
    await expect(
      serveFile(new Request('https://flare.test/flint/demo.png/raw'), fixture, {
        count: 'views',
        prepareTimeoutMs: 50,
      })
    ).rejects.toThrow(/timed out/i)
    expect(Date.now() - started).toBeLessThan(1000)
    expect(openedStream?.destroyed).toBe(true)

    // Early stream close during a hung DB write also releases immediately.
    let secondStream: Readable | undefined
    mocks.getFileStream.mockImplementationOnce(async () => {
      secondStream = new Readable({ read() {} })
      return secondStream
    })
    const pending = serveFile(
      new Request('https://flare.test/flint/demo.png/raw'),
      fixture,
      { count: 'views', prepareTimeoutMs: 10_000 }
    )
    await vi.waitFor(() => expect(secondStream).toBeDefined())
    secondStream!.destroy()
    await expect(pending).rejects.toThrow(/closed before serving/i)
    releaseDb()
  })

  it('coalesces concurrent view and download updates for one file into combined row updates and skips rejected downloads', async () => {
    // 416 unsatisfiable range download must not count a download.
    const badRange = await downloadGET(
      new Request('https://flare.test/api/files/hot-file/download', {
        headers: { range: 'bytes=9999-10000' },
      }),
      { params: Promise.resolve({ id: 'hot-file' }) }
    )
    expect(badRange.status).toBe(416)
    expect(mocks.update).not.toHaveBeenCalled()

    // Concurrent views + downloads on the same file share one per-file batch.
    let finishFirst!: () => void
    const updates: Array<{ views?: number; downloads?: number }> = []
    mocks.update.mockImplementation(async ({ data }) => {
      updates.push({
        views: data.views?.increment,
        downloads: data.downloads?.increment,
      })
      if (updates.length === 1) {
        await new Promise<void>((resolve) => {
          finishFirst = resolve
        })
      }
      return {}
    })

    const mixed = [
      ...Array.from({ length: 15 }, () =>
        rawGET(new Request('https://flare.test/flint/demo.png/raw'), {
          params: Promise.resolve({
            userUrlId: 'flint',
            filename: 'demo.png',
          }),
        })
      ),
      ...Array.from({ length: 10 }, () =>
        downloadGET(
          new Request('https://flare.test/api/files/hot-file/download'),
          { params: Promise.resolve({ id: 'hot-file' }) }
        )
      ),
    ]

    await vi.waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 25))
    finishFirst()

    const responses = await Promise.all(mixed)
    for (const response of responses) {
      expect(response.status).toBe(200)
      expect(await response.text()).toBe(sampleBytes.toString())
    }

    const totalViews = updates.reduce((sum, u) => sum + (u.views ?? 0), 0)
    const totalDownloads = updates.reduce(
      (sum, u) => sum + (u.downloads ?? 0),
      0
    )
    expect(totalViews).toBe(15)
    expect(totalDownloads).toBe(10)
    expect(updates.length).toBeLessThanOrEqual(4)
  })

  it('destroys active direct-upload streams and signals storage when the client disconnects mid-upload', async () => {
    const abort = new AbortController()
    const boundary = '----flaretest'
    let capturedStream: Readable | undefined
    let capturedSignal: AbortSignal | undefined

    const webBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          Buffer.from(
            `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="clip.bin"\r\nContent-Type: application/octet-stream\r\n\r\npartial-bytes`
          )
        )
      },
    })
    const req = new Request('https://flare.test/api/files', {
      method: 'POST',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      body: webBody,
      // @ts-expect-error -- Node fetch duplex option for streaming request bodies
      duplex: 'half',
      signal: abort.signal,
    })

    const fakeStorage = {
      uploadStream: vi.fn(
        async (
          stream: Readable,
          _path: string,
          _mime: string,
          signal?: AbortSignal
        ) => {
          capturedStream = stream
          capturedSignal = signal
          await new Promise<void>((_, reject) => {
            signal?.addEventListener('abort', () => reject(signal.reason), {
              once: true,
            })
          })
          return { size: 0 }
        }
      ),
    } as unknown as StorageProvider

    const uploadPromise = parseSingleFileUpload({
      req,
      storageProvider: fakeStorage,
      maxBytes: 1024 * 1024,
      quotaLimitBytes: 1024 * 1024,
      resolveDestination: async () => ({
        filePath: 'uploads/owner/1/clip.bin',
        urlPath: '/owner/clip.bin',
        displayName: 'clip.bin',
        urlSafeName: 'clip.bin',
      }),
    })

    await vi.waitFor(() => expect(capturedStream).toBeDefined())
    abort.abort(new Error('client disconnected'))

    await expect(uploadPromise).rejects.toThrow('client disconnected')
    expect(capturedSignal?.aborted).toBe(true)
    expect(capturedStream?.destroyed).toBe(true)
  })

  it('answers 503 with Retry-After on raw and /api/files when a requester saturates its stream slots without calling HeadObject or GetObject', async () => {
    const ip = '198.51.100.77'
    const held: (() => void)[] = []
    const queueAbort = new AbortController()
    const queued: Promise<unknown>[] = []
    try {
      for (let i = 0; i < FILE_STREAM_LIMITS.perRequester; i++) {
        const slot = await acquireFileStreamSlot(`ip:${ip}`)
        expect(typeof slot).toBe('function')
        held.push(slot as () => void)
      }
      for (let i = 0; i < FILE_STREAM_LIMITS.perRequesterWaiting; i++) {
        queued.push(acquireFileStreamSlot(`ip:${ip}`, queueAbort.signal))
      }

      const raw = await rawGET(
        new Request('https://flare.test/flint/demo.png/raw', {
          headers: { 'x-real-ip': ip },
        }),
        {
          params: Promise.resolve({ userUrlId: 'flint', filename: 'demo.png' }),
        }
      )
      expect(raw.status).toBe(503)
      expect(raw.headers.get('retry-after')).toBe('1')
      expect(raw.headers.get('cache-control')).toBe('no-store')

      const content = await contentGET(
        new Request('https://flare.test/api/files/flint/demo.png', {
          headers: { 'x-real-ip': ip },
        }),
        { params: Promise.resolve({ path: ['flint', 'demo.png'] }) }
      )
      expect(content.status).toBe(503)
      expect(content.headers.get('retry-after')).toBe('1')
      expect(content.headers.get('cache-control')).toBe('no-store')
      expect(mocks.getFileSize).not.toHaveBeenCalled()
      expect(mocks.getFileStream).not.toHaveBeenCalled()
      expect(mocks.update).not.toHaveBeenCalled()
    } finally {
      queueAbort.abort()
      await Promise.all(queued)
      for (const release of held) release()
    }
  })

  it('truncates readBoundedStream at maxBytes and destroys the stream when storage ignores Range', async () => {
    let pushed = 0
    const oversized = new Readable({
      read() {
        pushed++
        this.push(Buffer.alloc(4096, 0x61))
        if (pushed >= 100) this.push(null)
      },
    })
    const buf = await readBoundedStream(oversized, {
      idleMs: 1_000,
      maxBytes: 128,
      truncate: true,
    })
    expect(buf?.length).toBe(128)
    expect(oversized.destroyed).toBe(true)
  })

  it('bounds signed S3 download counter waits and rejects internal AbortErrors as 500, not 204', async () => {
    mocks.getDownloadUrl.mockResolvedValue('https://r2.test/signed-download')
    let releaseUpdate!: () => void
    mocks.update.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releaseUpdate = resolve
        })
    )
    const started = Date.now()
    await expect(
      serveFile(
        new Request('https://flare.test/api/files/file-signed/download'),
        { ...fixture, id: 'file-signed' },
        {
          disposition: 'attachment',
          count: 'downloads',
          signedRedirect: true,
          prepareTimeoutMs: 60,
        }
      )
    ).rejects.toMatchObject({ name: 'TimeoutError' })
    expect(Date.now() - started).toBeLessThan(500)
    releaseUpdate()

    // An internal AbortError while the caller did NOT abort must throw (500), never 204.
    mocks.getDownloadUrl.mockResolvedValue(null)
    mocks.getFileSize.mockRejectedValueOnce(
      Object.assign(new Error('internal abort'), { name: 'AbortError' })
    )
    await expect(
      serveFile(new Request('https://flare.test/flint/demo.png/raw'), fixture, {
        disposition: 'inline',
      })
    ).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('does not emit uncaughtException on ignored-field upload disconnect and waits for active storage writes before rejecting', async () => {
    const uncaught: Error[] = []
    const onUncaught = (err: Error) => uncaught.push(err)
    process.on('uncaughtException', onUncaught)
    try {
      // 1. Disconnecting during an ignored file field must not crash Node.
      const abortIgnored = new AbortController()
      const boundary = '----ignoredtest'
      const ignoredBody = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            Buffer.from(
              `--${boundary}\r\nContent-Disposition: form-data; name="other"; filename="skip.bin"\r\nContent-Type: application/octet-stream\r\n\r\npartial-ignored`
            )
          )
        },
      })
      const ignoredReq = new Request('https://flare.test/api/files', {
        method: 'POST',
        headers: {
          'content-type': `multipart/form-data; boundary=${boundary}`,
        },
        body: ignoredBody,
        // @ts-expect-error -- Node fetch duplex option
        duplex: 'half',
        signal: abortIgnored.signal,
      })
      const ignoredParse = parseSingleFileUpload({
        req: ignoredReq,
        storageProvider: {
          uploadStream: vi.fn(),
        } as unknown as StorageProvider,
        maxBytes: 1024 * 1024,
        quotaLimitBytes: 1024 * 1024,
        resolveDestination: vi.fn(),
      })
      await new Promise((resolve) => setTimeout(resolve, 25))
      abortIgnored.abort(new Error('client left on ignored field'))
      await expect(ignoredParse).rejects.toThrow('client left on ignored field')
      await new Promise((resolve) => setTimeout(resolve, 25))
      expect(uncaught).toEqual([])

      // 2. Aborting an active upload waits for storageProvider.uploadStream to
      // settle so caller cleanup never races a closing local file write.
      const abortActive = new AbortController()
      let storageSettled = false
      let storageStarted!: () => void
      const startedPromise = new Promise<void>((resolve) => {
        storageStarted = resolve
      })
      const activeBody = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            Buffer.from(
              `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="active.bin"\r\nContent-Type: application/octet-stream\r\n\r\npartial-bytes`
            )
          )
        },
      })
      const activeReq = new Request('https://flare.test/api/files', {
        method: 'POST',
        headers: {
          'content-type': `multipart/form-data; boundary=${boundary}`,
        },
        body: activeBody,
        // @ts-expect-error -- Node fetch duplex option
        duplex: 'half',
        signal: abortActive.signal,
      })
      const activeParse = parseSingleFileUpload({
        req: activeReq,
        storageProvider: {
          uploadStream: vi.fn(
            async (
              _stream: Readable,
              _path: string,
              _mime: string,
              signal?: AbortSignal
            ) => {
              storageStarted()
              await new Promise<void>((resolve) => {
                signal?.addEventListener(
                  'abort',
                  () => setTimeout(resolve, 35),
                  { once: true }
                )
              })
              storageSettled = true
              throw new Error('storage write closed')
            }
          ),
        } as unknown as StorageProvider,
        maxBytes: 1024 * 1024,
        quotaLimitBytes: 1024 * 1024,
        resolveDestination: async () => ({
          filePath: 'uploads/owner/1/active.bin',
          urlPath: '/owner/active.bin',
          displayName: 'active.bin',
          urlSafeName: 'active.bin',
        }),
      })
      await startedPromise
      abortActive.abort(new Error('aborted mid-write'))
      await expect(activeParse).rejects.toThrow('aborted mid-write')
      expect(storageSettled).toBe(true)
    } finally {
      process.off('uncaughtException', onUncaught)
    }
  })

  it('bounds stalled getFileSize calls under prepareTimeoutMs and releases stream slots', async () => {
    const ip = '198.51.100.91'
    let releaseStat!: () => void
    mocks.getFileSize.mockImplementationOnce(
      (_path: string, signal?: AbortSignal) =>
        new Promise<number>((resolve, reject) => {
          releaseStat = () => resolve(10)
          signal?.addEventListener('abort', () => reject(signal.reason), {
            once: true,
          })
        })
    )
    const started = Date.now()
    await expect(
      serveFile(
        new Request('https://flare.test/flint/demo.png/raw', {
          headers: { 'x-real-ip': ip },
        }),
        fixture,
        { disposition: 'inline', prepareTimeoutMs: 60 }
      )
    ).rejects.toMatchObject({ name: 'TimeoutError' })
    expect(Date.now() - started).toBeLessThan(500)
    releaseStat()

    // Verify all 64 slots for that IP are still available (none leaked).
    const slots: (() => void)[] = []
    try {
      for (let i = 0; i < FILE_STREAM_LIMITS.perRequester; i++) {
        const slot = await acquireFileStreamSlot(`ip:${ip}`)
        expect(typeof slot).toBe('function')
        slots.push(slot as () => void)
      }
    } finally {
      for (const release of slots) release()
    }
  })

  it('bounds readBoundedStream and toGuardedWebStream even when local fs open()/read() callbacks never return', async () => {
    const ip = '198.51.100.99'
    const hungOpen = createReadStream('/dev/null', {
      fs: {
        open() {
          /* Never invokes callback, simulating a wedged local mount. */
        },
        read() {},
        close(_fd: number, cb: (err?: NodeJS.ErrnoException | null) => void) {
          cb(null)
        },
      } as unknown as Parameters<typeof createReadStream>[1] extends infer O
        ? O extends { fs?: infer F }
          ? F
          : never
        : never,
    })

    // 1. Idle timeout inside withFileAdmission rejects promptly and frees admission.
    const t0 = Date.now()
    await expect(
      withFileAdmission(
        new Request('https://flare.test/api/favicon', {
          headers: { 'x-real-ip': ip },
        }),
        async () => {
          await readBoundedStream(hungOpen, { idleMs: 40 })
          return new Response('ok')
        }
      )
    ).rejects.toMatchObject({ name: 'TimeoutError' })
    expect(Date.now() - t0).toBeLessThan(2000)

    // Admission slot was freed (all perIpInFlight slots remain available).
    const admitted: (() => void)[] = []
    try {
      for (let i = 0; i < FILE_STREAM_LIMITS.perIpInFlight; i++) {
        const rel = admitFileRequest(
          new Request('https://flare.test/api/favicon', {
            headers: { 'x-real-ip': ip },
          })
        )
        expect(typeof rel).toBe('function')
        admitted.push(rel as () => void)
      }
    } finally {
      for (const rel of admitted) rel()
    }

    // 2. Caller abort also rejects readBoundedStream promptly on hung open().
    const hungAbort = createReadStream('/dev/null', {
      fs: {
        open() {},
        read() {},
        close(_fd: number, cb: (err?: NodeJS.ErrnoException | null) => void) {
          cb(null)
        },
      } as never,
    })
    const ac = new AbortController()
    const abortRead = readBoundedStream(hungAbort, {
      idleMs: 60_000,
      signal: ac.signal,
    })
    setTimeout(() => ac.abort(new Error('caller left')), 20)
    await expect(abortRead).rejects.toThrow('caller left')

    // 3. toGuardedWebStream rejects pending Response.arrayBuffer() on hung read().
    const hungRead = createReadStream('/dev/null', {
      fs: {
        open(
          _path: unknown,
          _flags: unknown,
          _mode: unknown,
          cb: (err: NodeJS.ErrnoException | null, fd: number) => void
        ) {
          cb(null, 42)
        },
        read() {
          /* Never invokes callback. */
        },
        close(_fd: number, cb: (err?: NodeJS.ErrnoException | null) => void) {
          cb(null)
        },
      } as never,
    })
    const onClose = vi.fn()
    const guarded = toGuardedWebStream(hungRead, { idleMs: 40, onClose })
    const t1 = Date.now()
    await expect(new Response(guarded).arrayBuffer()).rejects.toMatchObject({
      name: 'TimeoutError',
    })
    expect(Date.now() - t1).toBeLessThan(2000)
    expect(onClose).toHaveBeenCalledTimes(1)

    // 4. openGuardedStreamResponse bounds a hung open() under prepareTimeoutMs.
    const release = vi.fn()
    const t2 = Date.now()
    await expect(
      openGuardedStreamResponse(
        new Request('https://flare.test/api/avatars/a.jpg'),
        createReadStream('/dev/null', {
          fs: { open() {}, read() {}, close() {} } as never,
        }),
        { headers: {} },
        release,
        { prepareTimeoutMs: 40 }
      )
    ).rejects.toMatchObject({ name: 'TimeoutError' })
    expect(Date.now() - t2).toBeLessThan(2000)
    expect(release).toHaveBeenCalledTimes(1)

    // 5. openGuardedStreamResponse ends onReady() after prepareTimeoutMs.
    await expect(
      openGuardedStreamResponse(
        new Request('https://flare.test/api/avatars/a.jpg'),
        Readable.from([Buffer.from('hi')]),
        { headers: {} },
        release,
        { prepareTimeoutMs: 40, onReady: rejectOnAbort }
      )
    ).rejects.toMatchObject({ name: 'TimeoutError' })
    expect(release).toHaveBeenCalledTimes(2)
  })

  it('schedules late cleanup past settleGraceMs and waits for write settlement on limit-hit disconnect', async () => {
    const boundary = '----lateclean'
    // 1. Delayed write finishing after settleGraceMs triggers onLateCleanup.
    const lateCleaned: string[] = []
    let finishLateWrite!: () => void
    let startedLateWrite!: () => void
    const lateWriteStarted = new Promise<void>((resolve) => {
      startedLateWrite = resolve
    })
    const abortSlow = new AbortController()
    const slowBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          Buffer.from(
            `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="slow.bin"\r\nContent-Type: application/octet-stream\r\n\r\nbytes`
          )
        )
      },
    })
    const slowParse = parseSingleFileUpload({
      req: new Request('https://flare.test/api/files', {
        method: 'POST',
        headers: {
          'content-type': `multipart/form-data; boundary=${boundary}`,
        },
        body: slowBody,
        // @ts-expect-error -- Node fetch duplex option
        duplex: 'half',
        signal: abortSlow.signal,
      }),
      storageProvider: {
        uploadStream: vi.fn(async () => {
          startedLateWrite()
          await new Promise<void>((resolve) => {
            finishLateWrite = resolve
          })
          return { size: 5 }
        }),
      } as unknown as StorageProvider,
      maxBytes: 1024 * 1024,
      quotaLimitBytes: 1024 * 1024,
      settleGraceMs: 30,
      onLateCleanup: (filePath) => lateCleaned.push(filePath),
      resolveDestination: async () => ({
        filePath: 'uploads/owner/1/slow.bin',
        urlPath: '/owner/slow.bin',
        displayName: 'slow.bin',
        urlSafeName: 'slow.bin',
      }),
    })
    await lateWriteStarted
    abortSlow.abort(new Error('client left'))
    await expect(slowParse).rejects.toThrow('client left')
    expect(lateCleaned).toEqual([])
    finishLateWrite()
    await vi.waitFor(() =>
      expect(lateCleaned).toEqual(['uploads/owner/1/slow.bin'])
    )

    // 2. Limit-hit followed immediately by client disconnect still waits for write settlement.
    let limitWriteSettled = false
    let releaseLimitWrite!: () => void
    let startedLimitWrite!: () => void
    const limitStarted = new Promise<void>((resolve) => {
      startedLimitWrite = resolve
    })
    let bodyController!: ReadableStreamDefaultController<Uint8Array>
    const abortLimit = new AbortController()
    const limitBody = new ReadableStream<Uint8Array>({
      start(controller) {
        bodyController = controller
        // First 4 bytes stay under maxBytes: 8 so uploadStream starts running.
        controller.enqueue(
          Buffer.from(
            `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="big.bin"\r\nContent-Type: application/octet-stream\r\n\r\n0123`
          )
        )
      },
    })
    const limitParse = parseSingleFileUpload({
      req: new Request('https://flare.test/api/files', {
        method: 'POST',
        headers: {
          'content-type': `multipart/form-data; boundary=${boundary}`,
        },
        body: limitBody,
        // @ts-expect-error -- Node fetch duplex option
        duplex: 'half',
        signal: abortLimit.signal,
      }),
      storageProvider: {
        uploadStream: vi.fn(async (stream: Readable) => {
          startedLimitWrite()
          stream.resume()
          await new Promise<void>((resolve) => {
            releaseLimitWrite = resolve
          })
          limitWriteSettled = true
          throw new Error('aborted limit write')
        }),
      } as unknown as StorageProvider,
      maxBytes: 8,
      quotaLimitBytes: 1024 * 1024,
      resolveDestination: async () => ({
        filePath: 'uploads/owner/1/big.bin',
        urlPath: '/owner/big.bin',
        displayName: 'big.bin',
        urlSafeName: 'big.bin',
      }),
    })
    await limitStarted
    // Push bytes past maxBytes: 8 to trigger 'limit', then disconnect immediately.
    bodyController.enqueue(Buffer.from('456789abcdef'))
    setTimeout(() => abortLimit.abort(new Error('client left at limit')), 10)
    setTimeout(() => releaseLimitWrite(), 50)
    const limitResult = await limitParse
    expect(limitResult.limitHit).toBe('size')
    expect(limitWriteSettled).toBe(true)
  })

  it('authorizes HEAD /api/profile/export with the same account permissions as GET', () => {
    expect(requestPermissions('HEAD', '/api/profile/export')).toEqual(
      requestPermissions('GET', '/api/profile/export')
    )
    expect(requestPermissions('HEAD', '/api/profile/export')).toEqual([
      'profile.export',
      'files.read',
      'links.read',
    ])
    expect(requiredApiScope('HEAD', '/api/profile/export')).toBeNull()
  })

  it('cancels buffered fs.ReadStream responses without uncaught ERR_INVALID_STATE on reader, abort, or pipe cancellation', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'flare-cancel-'))
    const filePath = join(dir, 'buffered.bin')
    await writeFile(filePath, Buffer.alloc(16 * 1024, 0x42))
    const uncaught: Error[] = []
    const onUncaught = (err: Error) => uncaught.push(err)
    process.on('uncaughtException', onUncaught)
    try {
      for (let i = 0; i < 20; i++) {
        // 1. Reader cancellation right after reading the first buffered chunk.
        const body1 = createReadStream(filePath, { highWaterMark: 128 })
        body1.pause()
        const web1 = toGuardedWebStream(body1)
        const reader1 = web1.getReader()
        expect((await reader1.read()).done).toBe(false)
        await reader1.cancel()

        // 2. Signal abort followed immediately by reader cancellation.
        const ac = new AbortController()
        const body2 = createReadStream(filePath, { highWaterMark: 128 })
        body2.pause()
        const web2 = toGuardedWebStream(body2, { signal: ac.signal })
        const reader2 = web2.getReader()
        expect((await reader2.read()).done).toBe(false)
        ac.abort(new Error('client left'))
        await reader2.cancel().catch(() => {})

        // 3. Pipe cancellation after one chunk.
        const body3 = createReadStream(filePath, { highWaterMark: 128 })
        body3.pause()
        const web3 = toGuardedWebStream(body3)
        let chunks = 0
        await web3
          .pipeTo(
            new WritableStream({
              write() {
                if (++chunks >= 1) throw new Error('stop pipe')
              },
            })
          )
          .catch(() => {})
      }
      await new Promise((resolve) => setTimeout(resolve, 25))
      expect(uncaught).toEqual([])
    } finally {
      process.off('uncaughtException', onUncaught)
      await rm(dir, { recursive: true, force: true })
    }
  })
})
