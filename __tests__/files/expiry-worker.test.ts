import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { startFileExpiryWorker } from '@/lib/files/expiry-worker'

const mocks = vi.hoisted(() => ({
  process: vi.fn(),
  prune: vi.fn(),
  warn: vi.fn(),
}))
vi.mock('@/lib/files/expiry', () => ({
  processDueExpirations: mocks.process,
  pruneFinishedExpirations: mocks.prune,
}))
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ warn: mocks.warn }),
}))

let worker: ReturnType<typeof startFileExpiryWorker> | undefined

beforeEach(() => {
  vi.useFakeTimers()
  vi.resetAllMocks()
  mocks.process.mockResolvedValue(false)
  mocks.prune.mockResolvedValue(false)
})
afterEach(() => {
  worker?.stop()
  worker = undefined
})

describe('file expiry poller', () => {
  it('polls every 5 seconds, prunes hourly and survives a failed poll', async () => {
    worker = startFileExpiryWorker()
    expect(startFileExpiryWorker()).toBe(worker)
    mocks.process.mockRejectedValueOnce(new Error('Database unavailable'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(mocks.process).toHaveBeenCalledTimes(1)
    expect(mocks.warn).toHaveBeenCalledWith(
      'File expiry is unavailable; retrying on the next poll.'
    )
    await vi.advanceTimersByTimeAsync(5_000)
    expect(mocks.process).toHaveBeenCalledTimes(2)
    expect(mocks.prune).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect(mocks.prune).toHaveBeenCalledTimes(2)
  })

  it('goes on at once while more files are due, then polls as before', async () => {
    mocks.process.mockResolvedValueOnce(true).mockResolvedValueOnce(true)
    worker = startFileExpiryWorker()
    await vi.advanceTimersByTimeAsync(5_010)
    expect(mocks.process).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(4_900)
    expect(mocks.process).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(100)
    expect(mocks.process).toHaveBeenCalledTimes(4)
  })

  it('keeps pruning on the next poll while full batches remain', async () => {
    mocks.prune.mockResolvedValueOnce(true).mockResolvedValue(false)
    worker = startFileExpiryWorker()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(mocks.prune).toHaveBeenCalledTimes(2)
  })
})
