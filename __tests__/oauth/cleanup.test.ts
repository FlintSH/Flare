import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { startTransferCleanupWorker } from '@/lib/mcp/worker'
import { CLEANUP_BATCH_LIMIT, cleanUpSignIn } from '@/lib/oauth/cleanup'

const db = vi.hoisted(() => ({
  calls: [] as string[],
  statements: [] as Array<{ sql: string; values: unknown[] }>,
  failing: null as string | null,
  /** What each statement removes. */
  removes: {} as Record<string, number>,
  /** The connections nobody holds. */
  free: [] as string[],
  warn: vi.fn(),
}))
vi.mock('@/lib/database/prisma', () => {
  const run = (name: string) => {
    db.calls.push(name)
    if (db.failing === name) throw new Error('Database unavailable')
  }
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      db.statements.push({ sql: strings.join('?'), values })
      run('take connections')
      return db.free.map((id) => ({ id }))
    },
    agentConnection: {
      deleteMany: async (query: { where: { id: { in: string[] } } }) => {
        run('delete connections')
        return { count: query.where.id.in.length }
      },
    },
  }
  return {
    prisma: {
      $executeRaw: async (
        strings: TemplateStringsArray,
        ...values: unknown[]
      ) => {
        const sql = strings.join('?')
        db.statements.push({ sql, values })
        const [, table] = /DELETE FROM "(\w+)"/.exec(sql)!
        run(table)
        return db.removes[table] ?? 0
      },
      $transaction: async (work: (client: typeof tx) => Promise<unknown>) =>
        work(tx),
    },
  }
})
vi.mock('@/lib/logger', () => ({ createLogger: () => ({ warn: db.warn }) }))

const NOW = new Date('2026-11-21T12:00:00.000Z')

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  vi.clearAllMocks()
  db.calls.length = 0
  db.statements.length = 0
  db.failing = null
  db.removes = {}
  db.free = []
})

it('counts what each part of the sign-in cleanup removed', async () => {
  db.removes = { OAuthCode: 3, OAuthClient: 6, AgentToken: 5 }
  db.free = ['c1']
  expect(await cleanUpSignIn(NOW)).toEqual({
    codes: 3,
    clients: 6,
    pairs: 5,
    connections: 1,
  })
})

it('bounds every cleanup batch with CLEANUP_BATCH_LIMIT', async () => {
  expect(CLEANUP_BATCH_LIMIT).toBe(1000)
  await cleanUpSignIn(NOW)
  expect(db.statements).toHaveLength(4)
  for (const { sql, values } of db.statements) {
    expect(sql).toMatch(/LIMIT \? FOR UPDATE/i)
    expect(values).toContain(CLEANUP_BATCH_LIMIT)
  }
})

describe('the cleanup worker', () => {
  let worker: ReturnType<typeof startTransferCleanupWorker> | undefined
  afterEach(() => {
    worker?.stop()
    worker = undefined
  })
  const ONE_RUN = [
    'AgentTransfer',
    'OAuthCode',
    'OAuthClient',
    'AgentToken',
    'take connections',
  ]

  it('sweeps transfer URLs and then sign-in leftovers, every 15 minutes', async () => {
    worker = startTransferCleanupWorker()
    // Started twice, it is still one worker.
    expect(startTransferCleanupWorker()).toBe(worker)
    await vi.advanceTimersByTimeAsync(15 * 60_000 - 1)
    expect(db.calls).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(db.calls).toEqual(ONE_RUN)
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(db.calls).toEqual([...ONE_RUN, ...ONE_RUN])
    expect(db.warn).not.toHaveBeenCalled()
    worker.stop()
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(db.calls).toEqual([...ONE_RUN, ...ONE_RUN])
  })

  it('says so on its own line when the sign-in cleanup fails, without what failed, and tries again', async () => {
    db.failing = 'OAuthClient'
    worker = startTransferCleanupWorker()
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    // The transfer sweep had already run.
    expect(db.calls).toEqual(['AgentTransfer', 'OAuthCode', 'OAuthClient'])
    expect(db.warn.mock.calls).toEqual([
      ['Agent sign-in cleanup unavailable; retrying on the next run.'],
    ])
    db.failing = null
    db.calls.length = 0
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(db.calls).toEqual(ONE_RUN)
    expect(db.warn).toHaveBeenCalledTimes(1)
  })

  it('keeps its own message for a failed transfer sweep', async () => {
    db.failing = 'AgentTransfer'
    worker = startTransferCleanupWorker()
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(db.warn.mock.calls).toEqual([
      ['Transfer URL cleanup unavailable; retrying on the next run.'],
    ])
  })
})
