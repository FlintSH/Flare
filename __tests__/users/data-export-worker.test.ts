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
})
