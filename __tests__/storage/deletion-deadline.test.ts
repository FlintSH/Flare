import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({
  updateMany: vi.fn(async () => ({ count: 1 })),
  deleteMany: vi.fn(async () => ({ count: 1 })),
}))
const storage = vi.hoisted(() => ({
  deleteFile: vi.fn(),
}))

vi.mock('@/lib/database/prisma', () => ({
  prisma: { storageDeletion: db },
}))
vi.mock('@/lib/audit', () => ({ recordAudit: vi.fn(async () => {}) }))
vi.mock('@/lib/storage/target-provider', () => ({
  StorageTargetChangedError: class extends Error {},
  getStorageProviderForTarget: vi.fn(async () => storage),
}))

const job = {
  id: 'job-1',
  ownerId: 'owner',
  path: 'uploads/.exports/export-1-run-1.zip',
  provider: 'local',
  target: { provider: 'local' },
  status: 'processing',
  attempts: 1,
  leaseId: 'lease-1',
  leaseUntil: new Date(Date.now() + 120_000),
  writePending: false,
  availableAt: new Date(),
  createdAt: new Date(),
  updatedAt: new Date(),
  lastError: null,
}

describe('a storage deletion that never answers', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
  })
  afterEach(() => vi.useRealTimers())

  it('is given up on and retried later, so the batch moves on', async () => {
    const { processStorageDeletion, STORAGE_DELETION_DEADLINE_MS } =
      await import('@/lib/storage/deletion')
    storage.deleteFile.mockImplementationOnce(() => new Promise(() => {}))
    let done: boolean | undefined
    void processStorageDeletion(job as never).then((result) => {
      done = result
    })
    await vi.advanceTimersByTimeAsync(STORAGE_DELETION_DEADLINE_MS + 1)
    expect(done).toBe(false)
    expect(storage.deleteFile.mock.calls[0][1].aborted).toBe(true)
    expect(db.deleteMany).not.toHaveBeenCalled()
    // Put back as pending for a later try.
    expect(db.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'pending', leaseId: null }),
      })
    )
  })

  it('gives up on finding the storage too', async () => {
    const { processStorageDeletion, STORAGE_DELETION_DEADLINE_MS } =
      await import('@/lib/storage/deletion')
    const targets = await import('@/lib/storage/target-provider')
    vi.mocked(targets.getStorageProviderForTarget).mockImplementationOnce(
      () => new Promise(() => {})
    )
    const done = processStorageDeletion(job as never)
    await vi.advanceTimersByTimeAsync(STORAGE_DELETION_DEADLINE_MS + 1)
    await expect(done).resolves.toBe(false)
  })
})
