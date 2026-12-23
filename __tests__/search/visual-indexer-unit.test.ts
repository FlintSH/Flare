import { beforeEach, describe, expect, it, vi } from 'vitest'

import { queueExistingFiles } from '@/lib/search/visual/indexer'

const mocks = vi.hoisted(() => ({
  order: [] as string[],
  readConfig: vi.fn(),
  executeRaw: vi.fn(),
  transaction: vi.fn(),
}))

vi.mock('@/lib/config', () => ({
  getConfig: vi.fn(() => {
    throw new Error(
      'queueExistingFiles must read config inside the locked transaction'
    )
  }),
  readConfig: (...args: unknown[]) => {
    mocks.order.push('readConfig')
    return mocks.readConfig(...args)
  },
}))

vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    $transaction: mocks.transaction,
    $executeRaw: mocks.executeRaw,
  },
}))

beforeEach(() => {
  vi.resetAllMocks()
  mocks.order.length = 0
  mocks.executeRaw.mockImplementation(
    async (query: { strings?: readonly string[] }) => {
      const sql = Array.isArray(query)
        ? query.join('')
        : (query?.strings?.join('') ?? '')
      if (sql.includes('pg_advisory_xact_lock')) {
        mocks.order.push('lockSettings')
        return 0
      }
      mocks.order.push('update')
      return 3
    }
  )
  mocks.transaction.mockImplementation(
    async (work: (tx: unknown) => Promise<unknown>) =>
      work({
        $executeRaw: mocks.executeRaw,
        $queryRaw: async () => {
          mocks.order.push('queue')
          return [{ queued: 3 }]
        },
      })
  )
})

describe('queueExistingFiles settings lock ordering', () => {
  it('acquires lockSettings and reads config inside the transaction before updating File rows', async () => {
    mocks.readConfig.mockResolvedValue({
      settings: {
        general: {
          visualSearch: { enabled: true },
          ocr: { enabled: true },
        },
      },
    })

    const queued = await queueExistingFiles()
    expect(queued).toBe(3)
    expect(mocks.order[0]).toBe('lockSettings')
    expect(mocks.order[1]).toBe('readConfig')
    expect(mocks.order.slice(2)).toEqual(['queue', 'update'])
  })

  it('queues nothing if both switches were turned off before the settings lock was acquired', async () => {
    mocks.readConfig.mockResolvedValue({
      settings: {
        general: {
          visualSearch: { enabled: false },
          ocr: { enabled: false },
        },
      },
    })

    const queued = await queueExistingFiles()
    expect(queued).toBe(0)
    expect(mocks.order).toEqual(['lockSettings', 'readConfig'])
  })
})
