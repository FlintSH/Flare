import { GET, POST } from '@/app/api/integrations/route'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  list: vi.fn(),
  transaction: vi.fn(),
  tx: {
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(),
    user: { findUnique: vi.fn() },
    role: { findUnique: vi.fn() },
    webhook: { delete: vi.fn(), findFirst: vi.fn() },
  },
}))
vi.mock('@/lib/auth', () => ({ getAccessSession: mocks.session }))
vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    $transaction: mocks.transaction,
    apiToken: { findMany: mocks.list },
    webhook: { findMany: mocks.list },
    webhookDelivery: { findMany: mocks.list },
    uploadProfile: { findMany: mocks.list },
  },
}))

const post = (body: unknown, headers: Record<string, string> = {}) =>
  POST(
    new Request('http://localhost/api/integrations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })
  )

beforeEach(() => {
  vi.resetAllMocks()
  mocks.session.mockResolvedValue({
    user: { id: 'owner', permissions: ['webhooks.manage'] },
  })
  mocks.tx.user.findUnique.mockResolvedValue({
    roles: [
      {
        id: 'role-test',
        name: 'Test Role',
        description: null,
        color: '#64748b',
        position: 10,
        systemKey: null,
        permissions: ['webhooks.manage'],
      },
    ],
  })
  mocks.tx.role.findUnique.mockResolvedValue(null)
  mocks.list.mockResolvedValue([{ id: 'row' }])
  mocks.transaction.mockImplementation(
    (run: (tx: typeof mocks.tx) => Promise<unknown>) => run(mocks.tx)
  )
})

describe('integrations route', () => {
  it('lists only what the account manages, uncached', async () => {
    const response = await GET(new Request('http://localhost/api/integrations'))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toEqual({
      tokens: [],
      webhooks: [{ id: 'row' }],
      deliveries: [{ id: 'row' }],
      profiles: [],
    })
  })

  it('answers command results and refusals uncached', async () => {
    mocks.tx.webhook.findFirst.mockResolvedValueOnce({ id: 'hook' })
    const deleted = await post({ action: 'delete-webhook', id: 'hook' })
    expect(deleted.status).toBe(200)
    expect(deleted.headers.get('cache-control')).toBe('private, no-store')
    expect(await deleted.json()).toEqual({ ok: true })

    mocks.tx.webhook.findFirst.mockResolvedValueOnce(null)
    const missing = await post({ action: 'delete-webhook', id: 'gone' })
    expect(missing.status).toBe(400)
    expect(missing.headers.get('cache-control')).toBe('no-store')
    expect(await missing.json()).toEqual({ error: 'Webhook not found.' })
  })

  it('answers invalid and unauthorized commands before any change', async () => {
    const invalid = await post({ action: 'delete-webhook' })
    expect(invalid.status).toBe(400)
    expect(invalid.headers.get('cache-control')).toBe('private, no-store')
    expect(await invalid.json()).toEqual({
      error: 'Check the integration settings and try again.',
    })
    const forbidden = await post({ action: 'delete-token', id: 'token' })
    expect(forbidden.status).toBe(403)
    expect(await forbidden.json()).toEqual({
      error: 'You do not have permission to perform this action.',
    })
    expect(mocks.transaction).not.toHaveBeenCalled()
  })

  it('refuses API credentials on GET and POST even beside a valid session cookie', async () => {
    const getRes = await GET(
      new Request('http://localhost/api/integrations', {
        headers: { authorization: 'Bearer flr_some_token' },
      })
    )
    expect(getRes.status).toBe(401)
    expect(await getRes.json()).toEqual({
      error: 'API credentials cannot authorize this request.',
    })
    expect(mocks.session).not.toHaveBeenCalled()

    const postRes = await post(
      { action: 'delete-webhook', id: 'hook' },
      { authorization: 'Bearer flr_some_token' }
    )
    expect(postRes.status).toBe(401)
    expect(await postRes.json()).toEqual({
      error: 'API credentials cannot authorize this request.',
    })
    expect(mocks.transaction).not.toHaveBeenCalled()
  })

  it('rate limits excessive write bursts on POST with 429', async () => {
    const burstIp = { 'x-forwarded-for': '198.51.100.77' }
    for (let i = 0; i < 240; i++) {
      const response = await post({ action: 'delete-webhook' }, burstIp)
      expect(response.status).toBe(400)
    }
    const limited = await post({ action: 'delete-webhook' }, burstIp)
    expect(limited.status).toBe(429)
    expect(limited.headers.get('retry-after')).toBeTruthy()
  })
})
