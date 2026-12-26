import { beforeEach, describe, expect, it, vi } from 'vitest'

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
      await vi.advanceTimersByTimeAsync(120_000)
      expect(
        queue.processStorageDeletion.mock.calls.map(([job]) => job)
      ).toContainEqual({ id: 'next' })
    } finally {
      worker.stop()
    }
  })

  it.each([
    ['goes on at once after a round that deleted something', [true, false], 3],
    ['waits for the next poll when the whole round failed', [false, false], 1],
  ])('%s', async (_, outcomes, rounds) => {
    const { startStorageDeletionWorker } =
      await import('@/lib/storage/deletion-worker')
    const round = outcomes.map((deleted, id) => ({ id, deleted }))
    queue.claimStorageDeletions
      .mockReset()
      .mockResolvedValueOnce(round)
      .mockResolvedValueOnce(round)
      .mockResolvedValue([])
    queue.processStorageDeletion
      .mockReset()
      .mockImplementation(async (job: { deleted: boolean }) => job.deleted)
    const worker = startStorageDeletionWorker()
    try {
      await vi.advanceTimersByTimeAsync(5_100)
      expect(queue.claimStorageDeletions).toHaveBeenCalledTimes(rounds)
    } finally {
      worker.stop()
    }
  })
})
