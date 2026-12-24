import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { startTransferCleanupWorker } from '@/lib/mcp/worker'
import { SWEEP_BATCH, inBatches } from '@/lib/oauth/cleanup'

const db = vi.hoisted(() => ({ sweep: vi.fn(), warn: vi.fn() }))
vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    /** Called with the table a statement deletes from. */
    $executeRaw: async (strings: TemplateStringsArray) =>
      db.sweep(/DELETE FROM "(\w+)"/.exec(strings.join('?'))?.[1]),
    $transaction: async () => db.sweep('AgentConnection'),
  },
}))
vi.mock('@/lib/logger', () => ({ createLogger: () => ({ warn: db.warn }) }))

describe('sweeping in batches', () => {
  it('stops at the first batch that is not full', async () => {
    const remove = vi
      .fn<() => Promise<number>>()
      .mockResolvedValueOnce(SWEEP_BATCH)
      .mockResolvedValueOnce(SWEEP_BATCH - 1)
    expect(await inBatches(remove)).toBe(2 * SWEEP_BATCH - 1)
    expect(remove).toHaveBeenCalledTimes(2)
  })

  it('runs once when there is nothing to remove', async () => {
    const remove = vi.fn(async () => 0)
    expect(await inBatches(remove)).toBe(0)
    expect(remove).toHaveBeenCalledOnce()
  })

  it('ends after fifty batches even if every one comes back full', async () => {
    const remove = vi.fn(async () => SWEEP_BATCH)
    expect(await inBatches(remove)).toBe(50 * SWEEP_BATCH)
    expect(remove).toHaveBeenCalledTimes(50)
  })
})

describe('the cleanup worker', () => {
  let worker: ReturnType<typeof startTransferCleanupWorker> | undefined
  const swept = () => db.sweep.mock.calls.map(([table]) => table)
  beforeEach(() => {
    vi.useFakeTimers()
    db.sweep.mockReset().mockResolvedValue(0)
    db.warn.mockReset()
  })
  afterEach(() => {
    worker?.stop()
    vi.useRealTimers()
  })

  it('sweeps transfer URLs and sign-in leftovers every 15 minutes, once, until it is stopped', async () => {
    const run = [
      'AgentTransfer',
      'OAuthCode',
      // Registrations nobody used in a day, then those beyond the newest 500.
      'OAuthClient',
      'OAuthClient',
      'AgentToken',
      'AgentConnection',
    ]
    worker = startTransferCleanupWorker()
    expect(startTransferCleanupWorker()).toBe(worker)
    await vi.advanceTimersByTimeAsync(15 * 60_000 - 1)
    expect(swept()).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(swept()).toEqual(run)
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(swept()).toEqual([...run, ...run])
    worker.stop()
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(swept()).toEqual([...run, ...run])
    expect(db.warn).not.toHaveBeenCalled()
  })

  it('says so on its own line when the sign-in cleanup fails, without what failed, and tries again', async () => {
    db.sweep.mockImplementation(async (table) => {
      if (table === 'OAuthClient') throw new Error('Database unavailable')
      return 0
    })
    worker = startTransferCleanupWorker()
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    // The transfer sweep had already run.
    expect(swept()).toEqual(['AgentTransfer', 'OAuthCode', 'OAuthClient'])
    expect(db.warn.mock.calls).toEqual([
      ['Agent sign-in cleanup unavailable; retrying on the next run.'],
    ])
    db.sweep.mockReset().mockResolvedValue(0)
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(swept()).toContain('AgentConnection')
    expect(db.warn).toHaveBeenCalledOnce()
  })
})
