import type { Prisma, WebhookDelivery } from '@prisma/client'
import { type Server, createServer } from 'node:http'
import { type AddressInfo, createServer as createTcpServer } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { signWebhook } from '@/lib/integrations/security'
import {
  WEBHOOK_SECRET_PURPOSE,
  claimWebhookDeliveries,
  deliverWebhook,
  enqueueFileReady,
  fileReadyPayload,
  retryDelayMs,
  sendWebhook,
  testEventPayload,
  webhooksWithQueueRoom,
} from '@/lib/integrations/webhooks'
import { encryptSecret } from '@/lib/security/secret-box'

const dnsMock = vi.hoisted(() => ({
  override: null as
    null | (() => Promise<{ address: string; family: number }[]>),
}))
vi.mock('node:dns/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:dns/promises')>()
  return {
    ...actual,
    lookup: (...args: Parameters<typeof actual.lookup>) =>
      dnsMock.override ? dnsMock.override() : actual.lookup(...args),
  }
})

const db = vi.hoisted(() => ({
  findUnique: vi.fn(),
  updateMany: vi.fn(),
  count: vi.fn(),
  file: vi.fn(),
  transaction: vi.fn(),
  tx: {
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(),
    webhookDelivery: {
      updateMany: vi.fn(),
      count: vi.fn(),
    },
  },
}))
vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    $transaction: db.transaction,
    webhookDelivery: db,
    file: { findUnique: db.file },
  },
}))

let server: Server
let origin = ''
let received: {
  path: string
  body: string
  headers: Record<string, string | string[] | undefined>
}[]
const secret = 'whsec_test-secret'

beforeEach(async () => {
  vi.clearAllMocks()
  dnsMock.override = null
  db.transaction.mockImplementation(
    (run: (tx: typeof db.tx) => Promise<unknown>) => run(db.tx)
  )
  db.tx.webhookDelivery.updateMany.mockResolvedValue({ count: 0 })
  db.tx.webhookDelivery.count.mockResolvedValue(0)
  db.tx.$queryRaw.mockResolvedValue([])
  vi.stubEnv('FLARE_WEBHOOK_ALLOW_PRIVATE_NETWORK', 'true')
  vi.stubEnv('FLARE_EMAIL_ENCRYPTION_KEY', '')
  vi.stubEnv('FLARE_EMAIL_ENCRYPTION_KEY_FILE', '')
  vi.stubEnv(
    'NEXTAUTH_SECRET',
    'test-secret-for-webhooks-at-least-32-characters'
  )
  received = []
  db.file.mockResolvedValue({
    userId: 'user',
    visibility: 'PUBLIC',
    password: null,
  })
  server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk.toString()
    received.push({ path: request.url || '', body, headers: request.headers })
    if (request.url === '/redirect') {
      response.writeHead(302, { location: `${origin}/never` })
      response.end()
      return
    }
    if (request.url === '/retry') {
      response.writeHead(503)
      response.end('private-response-content')
      return
    }
    if (request.url === '/reject') {
      response.writeHead(400)
      response.end()
      return
    }
    if (request.url === '/large') {
      response.end('x'.repeat(33 * 1024))
      return
    }
    if (request.url === '/premature-close') {
      response.writeHead(200, { 'content-length': '100' })
      response.flushHeaders()
      setTimeout(() => request.socket.destroy(), 10)
      return
    }
    if (request.url === '/slow-ok') {
      response.writeHead(200, { 'content-type': 'text/plain' })
      response.write('ok')
      setTimeout(() => response.end(), 25)
      return
    }
    response.writeHead(204)
    response.end()
  })
  await new Promise<void>((resolve) => server.listen(0, resolve))
  origin = `http://localhost:${(server.address() as AddressInfo).port}`
})

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
  vi.unstubAllEnvs()
})

function claimed(attempts = 1): WebhookDelivery {
  const now = new Date()
  return {
    id: 'delivery',
    eventId: 'file.ready:file',
    webhookId: 'hook',
    payload: {
      id: 'file.ready:file',
      type: 'file.ready',
      version: 1,
      data: { id: 'file', visibility: 'PUBLIC', passwordProtected: false },
    },
    status: 'processing',
    attempts,
    availableAt: now,
    leaseId: 'lease',
    leaseUntil: new Date(Date.now() + 60_000),
    lastError: null,
    deliveredAt: null,
    createdAt: now,
    updatedAt: now,
  }
}

function configure(delivery: WebhookDelivery, path = '/ok') {
  db.findUnique.mockResolvedValue({
    ...delivery,
    webhook: {
      userId: 'user',
      enabled: true,
      url: origin + path,
      secret: encryptSecret(secret, WEBHOOK_SECRET_PURPOSE),
    },
  })
  db.updateMany.mockResolvedValue({ count: 1 })
}

describe('webhook delivery contract', () => {
  it('skips notifications at capacity without failing the upload transaction', async () => {
    const count = vi.fn().mockResolvedValue(5000)
    const createMany = vi.fn()
    const tx = {
      $executeRaw: vi.fn(),
      webhook: { findMany: vi.fn(async () => [{ id: 'hook' }]) },
      webhookDelivery: { count, createMany },
    } as unknown as Prisma.TransactionClient
    const file = {
      id: 'file',
      userId: 'user',
      name: 'file.png',
      mimeType: 'image/png',
      size: 1,
      uploadedAt: new Date(),
      visibility: 'PUBLIC',
      password: null,
    } as const
    await expect(enqueueFileReady(tx, file)).resolves.toBeUndefined()
    expect(createMany).not.toHaveBeenCalled()
    count.mockResolvedValueOnce(0).mockResolvedValueOnce(1000)
    await expect(enqueueFileReady(tx, file)).resolves.toBeUndefined()
    expect(createMany).not.toHaveBeenCalled()
  })
  it('admits webhooks in order until the webhook or account queue is full', async () => {
    const count = vi
      .fn()
      .mockResolvedValueOnce(4998)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(1000)
      .mockResolvedValueOnce(5)
    const tx = {
      webhookDelivery: { count },
    } as unknown as Prisma.TransactionClient
    await expect(
      webhooksWithQueueRoom(tx, 'user', ['a', 'b', 'c', 'd'])
    ).resolves.toEqual(['a', 'c'])
    const unfinished = { status: { in: ['pending', 'processing'] } }
    expect(count.mock.calls).toEqual([
      [{ where: { ...unfinished, webhook: { userId: 'user' } } }],
      [{ where: { ...unfinished, webhookId: 'a' } }],
      [{ where: { ...unfinished, webhookId: 'b' } }],
      [{ where: { ...unfinished, webhookId: 'c' } }],
    ])
  })
  it('builds test events from the file-ready contract', () => {
    const event = testEventPayload()
    expect(event).toEqual({
      version: 1,
      id: expect.stringMatching(/^test:[0-9a-f-]{36}$/),
      type: 'file.ready',
      test: true,
      occurredAt: expect.any(String),
      data: {
        id: 'example-file',
        name: 'example.png',
        mimeType: 'image/png',
        sizeBytes: 1024,
        visibility: 'PUBLIC',
        passwordProtected: false,
      },
    })
    expect(Date.parse(event.occurredAt)).not.toBeNaN()
    expect(testEventPayload().id).not.toBe(event.id)
  })
  it('sends a test event without looking for a source file', async () => {
    const payload = testEventPayload()
    const event = { ...claimed(), eventId: payload.id, payload }
    configure(event)
    db.file.mockResolvedValue(null)
    await deliverWebhook(event)
    expect(received).toHaveLength(1)
    expect(JSON.parse(received[0].body)).toEqual(payload)
  })
  it('sends signed bytes and stable event IDs through a pinned DNS connection', async () => {
    const event = claimed()
    configure(event)
    await deliverWebhook(event)
    expect(received).toHaveLength(1)
    const request = received[0]
    expect(request.headers['x-flare-event-id']).toBe(event.eventId)
    expect(request.headers['x-flare-signature']).toBe(
      signWebhook(
        secret,
        request.headers['x-flare-timestamp'] as string,
        request.body
      )
    )
    expect(db.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'delivery', status: 'processing', leaseId: 'lease' },
        data: expect.objectContaining({ status: 'delivered', leaseId: null }),
      })
    )
  })
  it('does not follow redirects or retain remote response bodies', async () => {
    await expect(
      sendWebhook(origin + '/redirect', secret, 'event', {})
    ).resolves.toBe(302)
    expect(received.map((item) => item.path)).toEqual(['/redirect'])
    const event = claimed()
    configure(event, '/retry')
    await deliverWebhook(event)
    expect(JSON.stringify(db.updateMany.mock.calls)).not.toContain(
      'private-response-content'
    )
  })
  it('bounds response bytes', async () => {
    await expect(
      sendWebhook(origin + '/large', secret, 'event', {})
    ).rejects.toThrow('32 KiB')
  })
  it('falls back to IPv4 when DNS returns a dead IPv6 address before a live IPv4 address', async () => {
    const ipv4Server = createServer((_req, res) => {
      res.writeHead(204)
      res.end()
    })
    await new Promise<void>((resolve) =>
      ipv4Server.listen(0, '127.0.0.1', resolve)
    )
    const { port } = ipv4Server.address() as AddressInfo
    dnsMock.override = async () => [
      { address: '::1', family: 6 },
      { address: '127.0.0.1', family: 4 },
    ]
    try {
      await expect(
        sendWebhook(`http://localhost:${port}/ipv4`, secret, 'event', {})
      ).resolves.toBe(204)
    } finally {
      await new Promise<void>((resolve) => ipv4Server.close(() => resolve()))
    }
  })
  it('fails quickly and clears its timeout on premature response close', async () => {
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout')
    const start = Date.now()
    await expect(
      sendWebhook(origin + '/premature-close', secret, 'event', {})
    ).rejects.toThrow(/prematurely|closed|hang up|aborted/i)
    expect(Date.now() - start).toBeLessThan(2000)
    expect(clearSpy).toHaveBeenCalled()
  })
  it('fails quickly without hanging 10s when the receiver replies 101 Switching Protocols', async () => {
    const rawServer = createTcpServer((socket) => {
      socket.once('data', () => {
        socket.write(
          'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n'
        )
      })
    })
    await new Promise<void>((resolve) =>
      rawServer.listen(0, '127.0.0.1', resolve)
    )
    const { port } = rawServer.address() as AddressInfo
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout')
    const start = Date.now()
    try {
      await expect(
        sendWebhook(`http://127.0.0.1:${port}/upgrade`, secret, 'event', {})
      ).rejects.toThrow('Webhook connection closed without a response.')
      expect(Date.now() - start).toBeLessThan(2000)
      expect(clearSpy).toHaveBeenCalled()
    } finally {
      await new Promise<void>((resolve) => rawServer.close(() => resolve()))
    }
  })
  it('completes normally for chunked responses that stream over time', async () => {
    await expect(
      sendWebhook(origin + '/slow-ok', secret, 'event', {})
    ).resolves.toBe(200)
  })
  it('claims deliveries with per-user round-robin scheduling and a per-user in-flight cap', async () => {
    await claimWebhookDeliveries()
    const [statement, ...params] = db.tx.$queryRaw.mock.calls[0]
    const sql = (statement as string[]).join('?')
    expect(sql).toMatch(
      /ROW_NUMBER\(\)\s+OVER\s*\(\s*PARTITION BY w\."userId"/i
    )
    expect(sql).toMatch(/GROUP BY w\."userId"/i)
    expect(sql).toMatch(/FOR UPDATE OF d SKIP LOCKED/i)
    // Per-user in-flight cap (2) is passed as a parameter alongside global slots (4).
    expect(params).toContain(2)
    expect(params).toContain(4)
  })
  it.each([
    [1, '/retry', 'pending'],
    [5, '/retry', 'failed'],
    [1, '/reject', 'failed'],
  ])(
    'bounds retries after attempt %s at %s',
    async (attempts, path, status) => {
      const event = claimed(attempts as number)
      configure(event, path as string)
      await deliverWebhook(event)
      expect(db.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status,
            leaseId: null,
            leaseUntil: null,
          }),
        })
      )
    }
  )
  it('rejects expired or replaced leases without sending', async () => {
    const event = claimed()
    configure({ ...event, leaseUntil: new Date(0) })
    await deliverWebhook(event)
    expect(received).toHaveLength(0)
    configure({ ...event, leaseId: 'replacement' })
    await deliverWebhook(event)
    expect(received).toHaveLength(0)
  })
  it('uses a bounded backoff schedule', () => {
    expect([1, 2, 3, 4, 5, 100].map(retryDelayMs)).toEqual([
      60_000, 300_000, 1_800_000, 7_200_000, 7_200_000, 7_200_000,
    ])
  })
  it.each([
    null,
    { userId: 'another-user', visibility: 'PUBLIC', password: null },
    { userId: 'user', visibility: 'PRIVATE', password: null },
    { userId: 'user', visibility: 'PUBLIC', password: 'hash' },
  ])('cancels delivery when source access no longer matches', async (file) => {
    const event = claimed()
    configure(event)
    db.file.mockResolvedValue(file)
    await deliverWebhook(event)
    expect(received).toHaveLength(0)
    expect(db.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'cancelled' }),
      })
    )
  })
  it('constructs an explicit minimal file payload', () => {
    const file = {
      id: 'file',
      userId: 'user',
      name: 'photo.png',
      mimeType: 'image/png',
      size: 1,
      uploadedAt: new Date(0),
      visibility: 'PRIVATE' as const,
      password: 'password-hash',
      ocrText: 'private text',
      path: '/private',
      urlPath: '?signature=secret',
    }
    expect(fileReadyPayload(file)).toEqual({
      version: 1,
      id: 'file.ready:file',
      type: 'file.ready',
      occurredAt: new Date(0).toISOString(),
      data: {
        id: 'file',
        name: 'photo.png',
        mimeType: 'image/png',
        sizeBytes: 1048576,
        visibility: 'PRIVATE',
        passwordProtected: true,
      },
    })
  })
})
