import { beforeEach, describe, expect, it, vi } from 'vitest'

import { WEBHOOK_CONCURRENCY } from '@/lib/integrations/webhooks'
import { startWebhookWorker } from '@/lib/integrations/worker'

const mocks = vi.hoisted(() => ({
  claimWebhookDeliveries: vi.fn(),
  deliverWebhook: vi.fn(),
  deleteMany: vi.fn(),
  run: null as
    null | ((worker: { runAgainIn(ms: number): void }) => Promise<void>),
  runAgainIn: vi.fn(),
}))

vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    webhookDelivery: { deleteMany: mocks.deleteMany },
  },
}))
vi.mock('@/lib/integrations/webhooks', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/integrations/webhooks')>()
  return {
    ...actual,
    claimWebhookDeliveries: mocks.claimWebhookDeliveries,
    deliverWebhook: mocks.deliverWebhook,
  }
})
vi.mock('@/lib/runtime/interval-worker', () => ({
  startIntervalWorker: (options: {
    run: (worker: { runAgainIn(ms: number): void }) => Promise<void>
  }) => {
    mocks.run = options.run
    return { stop: vi.fn(), wake: vi.fn() }
  },
}))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.run = null
  mocks.deleteMany.mockResolvedValue({ count: 0 })
  mocks.deliverWebhook.mockResolvedValue(undefined)
})

describe('webhook worker backlog draining', () => {
  it('schedules an immediate follow-up run when a full batch is claimed', async () => {
    startWebhookWorker()
    mocks.claimWebhookDeliveries.mockResolvedValue(
      Array.from({ length: WEBHOOK_CONCURRENCY }, (_, index) => ({
        id: `d-${index}`,
      }))
    )
    await mocks.run!({ runAgainIn: mocks.runAgainIn })
    expect(mocks.deliverWebhook).toHaveBeenCalledTimes(WEBHOOK_CONCURRENCY)
    expect(mocks.runAgainIn).toHaveBeenCalledExactlyOnceWith(0)
  })

  it('waits for the next poll when fewer than a full batch is claimed', async () => {
    startWebhookWorker()
    mocks.claimWebhookDeliveries.mockResolvedValue([{ id: 'd-0' }])
    await mocks.run!({ runAgainIn: mocks.runAgainIn })
    expect(mocks.deliverWebhook).toHaveBeenCalledTimes(1)
    expect(mocks.runAgainIn).not.toHaveBeenCalled()
  })
})
