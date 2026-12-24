import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { prisma } from '@/lib/database/prisma'
import { startDueWorkCheck } from '@/lib/runtime/due-work'
import { startIntervalWorker } from '@/lib/runtime/interval-worker'

const databaseUrl = await vi.hoisted(async () =>
  (await import('../helpers/database')).testDatabaseUrl('direct_pool')
)
vi.mock('@/lib/database/prisma', async () => {
  const { PrismaClient } = await import('@prisma/client')
  return {
    prisma: new PrismaClient({
      datasourceUrl:
        databaseUrl ?? 'postgresql://unused:unused@127.0.0.1:1/unused',
    }),
  }
})

const PAST = new Date(Date.now() - 1_000)
const LATER = new Date(Date.now() + 3_600_000)
const ID = 'due-work'

/** Per queue: rows its worker has to be woken for, and rows it must not be. */
const queues = {
  mail: {
    write: (row: object) =>
      prisma.mailOutbox.create({
        data: { purpose: 'test', recipient: ID, payload: 'x', ...row },
      }),
    clear: () => prisma.mailOutbox.deleteMany({ where: { recipient: ID } }),
    due: [{ availableAt: PAST }, { status: 'processing', leaseUntil: PAST }],
    notDue: [
      { availableAt: LATER },
      { status: 'processing', availableAt: PAST, leaseUntil: LATER },
      { status: 'sent', availableAt: PAST },
      { status: 'failed', availableAt: PAST },
    ],
  },
  webhooks: {
    write: (row: object) =>
      prisma.webhookDelivery.create({
        data: { eventId: ID, webhookId: ID, payload: {}, ...row },
      }),
    clear: () => prisma.webhookDelivery.deleteMany({ where: { eventId: ID } }),
    due: [{ availableAt: PAST }, { status: 'processing', leaseUntil: PAST }],
    notDue: [
      { availableAt: LATER },
      { status: 'processing', availableAt: PAST, leaseUntil: LATER },
      { status: 'delivered', availableAt: PAST },
    ],
  },
  'storage-deletion': {
    write: (row: object) =>
      prisma.storageDeletion.create({
        data: { ownerId: ID, path: 'none', provider: 'unknown', ...row },
      }),
    clear: () => prisma.storageDeletion.deleteMany({ where: { ownerId: ID } }),
    due: [{ availableAt: PAST }, { status: 'processing', leaseUntil: PAST }],
    notDue: [
      { availableAt: LATER },
      { availableAt: PAST, writePending: true },
      { status: 'processing', availableAt: PAST, leaseUntil: LATER },
    ],
  },
  'data-exports': {
    write: (row: object) =>
      prisma.dataExport.create({ data: { userId: ID, ...row } }),
    clear: () => prisma.dataExport.deleteMany({ where: { userId: ID } }),
    due: [{}, { leaseUntil: PAST }, { status: 'running', leaseUntil: PAST }],
    notDue: [
      { leaseUntil: LATER },
      { status: 'running', leaseUntil: LATER },
      { status: 'ready' },
    ],
  },
}

describe.skipIf(!databaseUrl)('the check for due work', () => {
  const woken: string[] = []
  const workers = Object.keys(queues).map((key) =>
    startIntervalWorker({
      key,
      everyMs: 3_600_000,
      run: () => void woken.push(key),
      logger: { warn: vi.fn() },
      failure: '',
    })
  )
  /** Which workers one check wakes. */
  const check = async () => {
    woken.length = 0
    const queried = vi.spyOn(prisma, '$queryRaw')
    const worker = startDueWorkCheck()
    try {
      worker.wake()
      await vi.waitFor(() => expect(queried).toHaveBeenCalled())
      await queried.mock.results[0].value
      // The wakes start on their own timers.
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(queried).toHaveBeenCalledTimes(1)
    } finally {
      worker.stop()
      queried.mockRestore()
    }
    return woken
  }
  const clear = async () => {
    for (const queue of Object.values(queues)) await queue.clear()
    await prisma.user.deleteMany({ where: { id: ID } })
  }

  beforeAll(async () => {
    await clear()
    await prisma.user.create({
      data: {
        id: ID,
        name: ID,
        urlId: ID,
        uploadToken: ID,
        webhooks: {
          create: { id: ID, name: ID, url: 'https://x.test', secret: ID },
        },
      },
    })
  })
  afterAll(async () => {
    for (const worker of workers) worker.stop()
    if (databaseUrl) await clear()
    await prisma.$disconnect()
  })

  it('wakes nobody while nothing is due', async () => {
    expect(await check()).toEqual([])
  })

  for (const [key, { write, clear, due, notDue }] of Object.entries(queues)) {
    it(`wakes only ${key} for each kind of row it claims`, async () => {
      for (const row of due) {
        await write(row)
        expect(await check(), JSON.stringify(row)).toEqual([key])
        await clear()
      }
      for (const row of notDue) {
        await write(row)
        expect(await check(), JSON.stringify(row)).toEqual([])
        await clear()
      }
    })
  }
})
