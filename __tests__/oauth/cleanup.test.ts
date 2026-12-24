import { afterEach, describe, expect, it, vi } from 'vitest'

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
  afterEach(() => vi.useRealTimers())

  it('runs every 15 minutes, once even when started twice, until it is stopped', async () => {
    vi.useFakeTimers()
    db.sweep.mockResolvedValue(0)
    const worker = startTransferCleanupWorker()
    expect(startTransferCleanupWorker()).toBe(worker)
    await vi.advanceTimersByTimeAsync(15 * 60_000 - 1)
    expect(db.sweep).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    const once = db.sweep.mock.calls.length
    expect(once).toBeGreaterThan(0)
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(db.sweep).toHaveBeenCalledTimes(2 * once)
    worker.stop()
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(db.sweep).toHaveBeenCalledTimes(2 * once)
    db.sweep.mockReset()
  })

  it('says so on its own line when the sign-in cleanup fails, without what failed, and tries again', async () => {
    vi.useFakeTimers()
    const swept = () => db.sweep.mock.calls.map(([table]) => table)
    db.sweep.mockImplementation(async (table) => {
      if (table === 'OAuthClient') throw new Error('Database unavailable')
      return 0
    })
    const worker = startTransferCleanupWorker()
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
    worker.stop()
  })
})
