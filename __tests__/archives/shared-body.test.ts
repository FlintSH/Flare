import { POST as sharedEntry } from '@/app/api/files/[id]/archive/share/entry/route'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { archiveRoutes } from '@/lib/archives/http'
import {
  SHARED_ARCHIVE_RATE_LIMITS,
  sharedArchiveBody,
  sharedArchiveGuard,
} from '@/lib/archives/sharing'
import { configureAuditWriter } from '@/lib/audit'
import { routes } from '@/lib/http/route'
import { loggers } from '@/lib/logger'

const archiveRoute = (action: () => Promise<unknown>) =>
  routes('/api/files/[id]/archive/share', archiveRoutes)(action)(
    new Request('http://localhost/api/files/archive-file/archive/share')
  )

vi.mock('@/lib/auth', () => ({ getAccessSession: async () => null }))
vi.mock('@/lib/database/prisma', () => ({ prisma: {} }))

function json(body = '{}', contentType = 'application/json') {
  return new Request('http://localhost/api/files/source/archive/share', {
    method: 'POST',
    headers: { 'Content-Type': contentType },
    body,
  })
}

function unfinished(form = false) {
  const controller = new AbortController()
  const cancelled = vi.fn()
  let entered!: () => void
  const reading = new Promise<void>((resolve) => {
    entered = resolve
  })
  const body = new ReadableStream<Uint8Array>(
    {
      pull(stream) {
        stream.enqueue(
          new TextEncoder().encode(form ? 'path=' : '{"password":')
        )
        entered()
        return new Promise<void>(() => {})
      },
      cancel: cancelled,
    },
    { highWaterMark: 0 }
  )
  const request = new Request(
    'http://localhost/api/files/source/archive/share',
    {
      method: 'POST',
      headers: {
        'Content-Type': form
          ? 'application/x-www-form-urlencoded'
          : 'application/json',
      },
      body,
      signal: controller.signal,
      duplex: 'half',
    } as RequestInit & { duplex: 'half' }
  )
  return { request, controller, cancelled, reading }
}

describe('shared archive request bodies', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  it.each([false, true])(
    'cancels an unfinished body at five seconds (form=%s)',
    async (form) => {
      const deadline = new AbortController()
      const timeout = vi
        .spyOn(AbortSignal, 'timeout')
        .mockReturnValue(deadline.signal)
      const input = unfinished(form)
      const outcome = sharedArchiveBody(input.request, form).catch(
        (error) => error
      )
      await input.reading
      expect(timeout).toHaveBeenCalledWith(5000)
      expect(input.cancelled).not.toHaveBeenCalled()
      deadline.abort()
      expect(await outcome).toMatchObject({
        status: 408,
        message:
          'Shared archive request body exceeded the five-second time limit.',
      })
      expect(input.cancelled).toHaveBeenCalledOnce()
    }
  )

  it('cancels an unfinished body when the visitor leaves', async () => {
    const input = unfinished()
    const outcome = sharedArchiveBody(input.request).catch((error) => error)
    await input.reading
    input.controller.abort()
    expect(await outcome).toMatchObject({
      status: 408,
      message: 'Archive request was cancelled.',
    })
    expect(input.cancelled).toHaveBeenCalledOnce()
  })

  it.each([
    { body: '{}', type: 'text/plain', status: 415 },
    { body: '{', type: 'application/json', status: 400 },
    { body: 'x'.repeat(16385), type: 'application/json', status: 413 },
  ])(
    'refuses a body it cannot use ($status)',
    async ({ body, type, status }) => {
      expect(
        (await archiveRoute(() => sharedArchiveBody(json(body, type)))).status
      ).toBe(status)
    }
  )

  it('rejects an oversized stream without waiting for its cancellation callback', async () => {
    const cancelled = vi.fn(() => new Promise<void>(() => {}))
    const body = new ReadableStream<Uint8Array>({
      start(stream) {
        stream.enqueue(new Uint8Array(16385))
      },
      cancel: cancelled,
    })
    const request = new Request(
      'http://localhost/api/files/source/archive/share',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        duplex: 'half',
      } as RequestInit & { duplex: 'half' }
    )
    await expect(sharedArchiveBody(request)).rejects.toMatchObject({
      status: 413,
    })
    expect(cancelled).toHaveBeenCalledOnce()
  })

  it('reports a request the browser cancelled as 408, not a server failure', async () => {
    const error = vi.spyOn(loggers.files, 'error')
    const response = await archiveRoute(async () => {
      throw new DOMException('The operation was aborted.', 'AbortError')
    })
    expect(response.status).toBe(408)
    expect(error).not.toHaveBeenCalled()
  })

  it('records malformed entry requests without copying bodies or query strings into the log', async () => {
    vi.stubEnv('NEXTAUTH_URL', 'http://localhost')
    const events: unknown[] = []
    configureAuditWriter(async (event) => {
      events.push(event)
    })
    const response = await sharedEntry(
      new Request(
        'http://localhost/api/files/archive-file/archive/share/entry?private-query=secret',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'http://localhost',
          },
          body: '{"password":"secret-body',
        }
      ),
      { params: Promise.resolve({ id: 'archive-file' }) }
    )
    expect(response.status).toBe(400)
    expect(events[0]).toMatchObject({
      action: 'archive.entry.read',
      outcome: 'failure',
      targetId: 'archive-file',
      route: '/api/files/[id]/archive/share/entry',
    })
    expect(JSON.stringify(events)).not.toMatch(/secret-body|private-query/)
  })
})

describe('shared archive request limits', () => {
  const guard = (kind: 'listing' | 'entry', address: string) =>
    sharedArchiveGuard(
      new Request('http://localhost/api/files/source/archive/share', {
        method: 'POST',
        headers: { 'x-real-ip': address },
      }),
      kind
    )

  it('keeps separate per-address budgets for listings and entry reads', async () => {
    for (let index = 0; index < SHARED_ARCHIVE_RATE_LIMITS.listing; index++)
      expect(await guard('listing', '198.51.100.80')).toBeNull()
    const refused = await guard('listing', '198.51.100.80')
    expect(refused?.status).toBe(429)
    expect(refused?.headers.get('Retry-After')).toBe('60')
    // Polling a listing never spends the budget that previews and media use.
    expect(await guard('entry', '198.51.100.80')).toBeNull()
    expect(await guard('listing', '198.51.100.81')).toBeNull()
  })
})
