import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const jobs = vi.hoisted(() => ({
  claimExport: vi.fn(async () => null),
  failNextExport: vi.fn(async () => {}),
  runExport: vi.fn(async () => {}),
  expireExports: vi.fn(async () => 0),
}))
const storage = vi.hoisted(() => {
  // Another bundle's copy of the class: not the one the worker imports.
  class StorageSettingsError extends Error {
    name = 'StorageSettingsError'
  }
  return { getStorageProvider: vi.fn(), StorageSettingsError }
})

vi.mock('@/lib/users/export-jobs', async (original) => ({
  ...(await original<typeof import('@/lib/users/export-jobs')>()),
  ...jobs,
}))
vi.mock('@/lib/storage', async (original) => ({
  ...(await original<typeof import('@/lib/storage')>()),
  getStorageProvider: storage.getStorageProvider,
}))
vi.mock('@/lib/users/export-archive', () => ({
  removeAbandonedSpools: async () => {},
}))

describe('the data export worker', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
  })
  afterEach(() => vi.useRealTimers())

  it('lets go of a storage lookup that never answers and keeps working', async () => {
    const { startDataExportWorker } = await import('@/lib/users/export-worker')
    const { WRITE_DEADLINE_MS } = await import('@/lib/users/export-jobs')
    storage.getStorageProvider
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValue({ target: { provider: 'local' } })
    const worker = startDataExportWorker()
    try {
      await vi.advanceTimersByTimeAsync(1_000 + WRITE_DEADLINE_MS)
      // A lookup that timed out isn't the export's fault: no try is spent.
      expect(jobs.failNextExport).not.toHaveBeenCalled()
      expect(jobs.claimExport).not.toHaveBeenCalled()
      // The next poll runs as usual.
      await vi.advanceTimersByTimeAsync(5_000)
      expect(jobs.claimExport).toHaveBeenCalled()
    } finally {
      worker.stop()
    }
  })

  it('spends a try only when the storage settings can’t be used', async () => {
    const { startDataExportWorker } = await import('@/lib/users/export-worker')
    storage.getStorageProvider
      .mockRejectedValueOnce(new Error('Connection reset'))
      .mockRejectedValueOnce(
        new storage.StorageSettingsError('Bucket name is required')
      )
      .mockResolvedValue({ target: { provider: 'local' } })
    const worker = startDataExportWorker()
    try {
      await vi.advanceTimersByTimeAsync(1_000)
      expect(jobs.failNextExport).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(jobs.failNextExport).toHaveBeenCalledTimes(1)
    } finally {
      worker.stop()
    }
  })

  it('keeps checking for expired exports after a check that never answers', async () => {
    const { startDataExportWorker } = await import('@/lib/users/export-worker')
    const { WRITE_DEADLINE_MS } = await import('@/lib/users/export-jobs')
    storage.getStorageProvider.mockResolvedValue({
      target: { provider: 'local' },
    })
    jobs.expireExports.mockImplementationOnce(() => new Promise(() => {}))
    const worker = startDataExportWorker()
    try {
      await vi.advanceTimersByTimeAsync(5_000 + WRITE_DEADLINE_MS + 60_000)
      expect(jobs.expireExports).toHaveBeenCalledTimes(2)
    } finally {
      worker.stop()
    }
  })
})
