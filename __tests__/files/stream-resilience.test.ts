import { NextRequest } from 'next/server'

import { GET as rawGET } from '@/app/(raw)/[userUrlId]/[filename]/raw/route'
import { GET as avatarGET } from '@/app/api/avatars/[filename]/route'
import { GET as contentGET } from '@/app/api/files/[...path]/route'
import { GET as thumbnailGET } from '@/app/api/files/[id]/thumbnail/route'
import { Readable } from 'node:stream'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { auditSettled, configureAuditWriter } from '@/lib/audit'
import {
  FILE_STREAM_LIMITS,
  acquireFileStreamSlot,
  toGuardedWebStream,
} from '@/lib/files/stream-guard'

const mocks = vi.hoisted(() => ({
  findFile: vi.fn(),
  findOwner: vi.fn(),
  update: vi.fn(),
  getFileSize: vi.fn(),
  getFileStream: vi.fn(),
  getPublicUrl: vi.fn(),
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
    getDownloadUrl: async () => null,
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

describe('guarded web stream lifecycle', () => {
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
})

describe('file stream concurrency gate and fairness', () => {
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

    // Noisy requester fills its active cap (2/2).
    const r1 = await acquireFileStreamSlot(noisy, undefined, limits)
    const r2 = await acquireFileStreamSlot(noisy, undefined, limits)
    expect(typeof r1).toBe('function')
    expect(typeof r2).toBe('function')

    // Other requester gets the 3rd total slot immediately.
    const o1 = await acquireFileStreamSlot(other, undefined, limits)
    expect(typeof o1).toBe('function')

    // Noisy requester queues 2 waiters, and its 5th request sheds immediately.
    const noisyWait1 = acquireFileStreamSlot(noisy, undefined, limits)
    const noisyWait2 = acquireFileStreamSlot(noisy, undefined, limits)
    expect(await acquireFileStreamSlot(noisy, undefined, limits)).toBe('busy')

    // Other requester queues behind noisy's 2 waiters.
    const otherWait = acquireFileStreamSlot(other, undefined, limits)

    // When o1 releases, noisy is still at its perRequester cap (2/2), so
    // otherWait must receive the slot instead of head-of-line blocking behind noisy!
    ;(o1 as () => void)()
    const o2 = await otherWait
    expect(typeof o2).toBe('function')

    // Releasing all slots wakes noisyWait1 and noisyWait2 cleanly.
    ;(r1 as () => void)()
    ;(r2 as () => void)()
    const nw1 = await noisyWait1
    const nw2 = await noisyWait2
    expect(typeof nw1).toBe('function')
    expect(typeof nw2).toBe('function')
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

    // Gate is immediately ready after the burst.
    const after = await acquireFileStreamSlot('user:u-0', undefined, limits)
    expect(typeof after).toBe('function')
    ;(after as () => void)()
  })

  it('removes a queued waiter immediately when its request aborts', async () => {
    const limits = {
      total: 1,
      perRequester: 1,
      maxWaiting: 1,
      perRequesterWaiting: 1,
      queueWaitMs: 5_000,
    }
    const held = await acquireFileStreamSlot(
      'ip:198.51.100.9',
      undefined,
      limits
    )
    expect(typeof held).toBe('function')

    const abort = new AbortController()
    const queued = acquireFileStreamSlot(
      'ip:198.51.100.9',
      abort.signal,
      limits
    )
    abort.abort(new Error('cancelled'))
    expect(await queued).toBe('aborted')

    // Queue space was freed immediately, so another waiter can queue and acquire on release.
    const next = acquireFileStreamSlot('ip:198.51.100.10', undefined, limits)
    ;(held as () => void)()
    const granted = await next
    expect(typeof granted).toBe('function')
    ;(granted as () => void)()
  })
})

describe('file delivery resilience', () => {
  it('answers HEAD on raw, content, thumbnail, and avatar routes without calling getFileStream', async () => {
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
      new NextRequest('https://flare.test/api/avatars/owner.jpg', {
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

  it('returns 204 without touching storage when a request is already aborted', async () => {
    const abort = new AbortController()
    abort.abort(new Error('client gone'))
    const response = await rawGET(
      new Request('https://flare.test/flint/demo.png/raw', {
        signal: abort.signal,
      }),
      { params: Promise.resolve({ userUrlId: 'flint', filename: 'demo.png' }) }
    )
    expect(response.status).toBe(204)
    expect(mocks.getFileSize).not.toHaveBeenCalled()
    expect(mocks.getFileStream).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('coalesces concurrent view-count updates for a hot file into batched increments', async () => {
    let finishFirst!: () => void
    const increments: number[] = []
    mocks.update.mockImplementation(async ({ data }) => {
      const amount = data.views.increment as number
      increments.push(amount)
      if (increments.length === 1) {
        await new Promise<void>((resolve) => {
          finishFirst = resolve
        })
      }
      return {}
    })

    const requests = Array.from({ length: 40 }, () =>
      rawGET(new Request('https://flare.test/flint/demo.png/raw'), {
        params: Promise.resolve({ userUrlId: 'flint', filename: 'demo.png' }),
      })
    )

    // Wait until the first update is in flight and the other 39 are queued behind it.
    await vi.waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 25))
    finishFirst()

    const responses = await Promise.all(requests)
    for (const response of responses) {
      expect(response.status).toBe(200)
      expect(await response.text()).toBe(sampleBytes.toString())
    }

    // Total increments equal 40, committed in far fewer than 40 DB updates.
    expect(increments.reduce((sum, n) => sum + n, 0)).toBe(40)
    expect(increments.length).toBeLessThanOrEqual(4)
  })

  it('destroys every stream in a coalesced view batch when the database write rejects', async () => {
    let finishFirst!: () => void
    const opened: Readable[] = []
    mocks.getFileStream.mockImplementation(async () => {
      const stream = Readable.from([sampleBytes])
      opened.push(stream)
      return stream
    })
    let calls = 0
    mocks.update.mockImplementation(async () => {
      calls++
      if (calls === 1) {
        await new Promise<void>((resolve) => {
          finishFirst = resolve
        })
        return {}
      }
      throw new Error('database busy')
    })

    const requests = Array.from({ length: 6 }, () =>
      rawGET(new Request('https://flare.test/flint/demo.png/raw'), {
        params: Promise.resolve({ userUrlId: 'flint', filename: 'demo.png' }),
      })
    )
    await vi.waitFor(() => expect(opened).toHaveLength(6))
    finishFirst()

    const responses = await Promise.all(requests)
    expect(responses[0].status).toBe(200)
    expect(await responses[0].text()).toBe(sampleBytes.toString())
    for (const response of responses.slice(1)) {
      expect(response.status).toBe(500)
    }
    for (const stream of opened.slice(1)) {
      expect(stream.destroyed).toBe(true)
    }
  })

  it('answers 503 with Retry-After on raw and /api/files when a requester saturates its slots', async () => {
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
      expect(mocks.getFileStream).not.toHaveBeenCalled()
    } finally {
      queueAbort.abort()
      await Promise.all(queued)
      for (const release of held) release()
    }
  })
})
