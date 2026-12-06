import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const queue = vi.hoisted(() => ({
  claimStorageDeletions: vi.fn(),
  processStorageDeletion: vi.fn(),
}))
vi.mock('@/lib/storage/deletion', async (original) => ({
  ...(await original<typeof import('@/lib/storage/deletion')>()),
  ...queue,
}))
vi.mock('@/lib/database/prisma', () => ({ prisma: {} }))

describe('the storage cleanup worker', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
  })
  afterEach(() => vi.useRealTimers())

  it('moves on from a claim that never answers', async () => {
    const { startStorageDeletionWorker, STORAGE_DELETION_CLAIM_DEADLINE_MS } =
      await import('@/lib/storage/deletion-worker')
    queue.claimStorageDeletions
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValue([{ id: 'next' }])
    queue.processStorageDeletion.mockResolvedValue(true)
    const worker = startStorageDeletionWorker()
    try {
      await vi.advanceTimersByTimeAsync(
        5_000 + STORAGE_DELETION_CLAIM_DEADLINE_MS + 10_000
      )
      expect(queue.processStorageDeletion.mock.calls[0]?.[0]).toEqual({
        id: 'next',
      })
    } finally {
      worker.stop()
    }
  })

  it('claims again while a job is stuck on hung storage', async () => {
    const { startStorageDeletionWorker } =
      await import('@/lib/storage/deletion-worker')
    queue.claimStorageDeletions
      .mockResolvedValueOnce([{ id: 'stuck' }])
      .mockResolvedValue([{ id: 'next' }])
    queue.processStorageDeletion
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValue(true)
    const worker = startStorageDeletionWorker()
    try {
      await vi.advanceTimersByTimeAsync(10_000)
      expect(
        queue.processStorageDeletion.mock.calls.map(([job]) => job)
      ).toContainEqual({ id: 'next' })
    } finally {
      worker.stop()
    }
  })
})
