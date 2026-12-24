import { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { withReconnect } from '@/lib/database/reconnect'

import { testDatabaseUrl } from '../helpers/database'

const CONNECTIONS = 6
const databaseUrl = testDatabaseUrl('direct_pool', {
  application_name: 'flare-reconnect',
  connection_limit: String(CONNECTIONS),
})
const suite = databaseUrl ? describe : describe.skip

suite('Prisma after PostgreSQL closed its connections', () => {
  let admin: PrismaClient
  let client: PrismaClient
  let prisma: PrismaClient

  const connections = async () => {
    const [{ open }] = await admin.$queryRaw<[{ open: number }]>`
      SELECT count(*)::int AS open FROM pg_stat_activity
      WHERE application_name = 'flare-reconnect'`
    return open
  }

  beforeAll(() => {
    admin = new PrismaClient({
      datasourceUrl: testDatabaseUrl('direct_pool')!,
    })
    client = new PrismaClient({ datasourceUrl: databaseUrl! })
    prisma = withReconnect(client)
  })

  // Every connection of the pool is open, and then dead.
  beforeEach(async () => {
    await Promise.all(
      Array.from(
        { length: CONNECTIONS },
        () => prisma.$queryRaw`SELECT pg_sleep(0.3)::text`
      )
    )
    expect(await connections()).toBe(CONNECTIONS)
    await admin.$queryRaw`
      SELECT pg_terminate_backend(pid) FROM pg_stat_activity
      WHERE application_name = 'flare-reconnect'`
    await expect.poll(connections).toBe(0)
  })

  afterAll(async () => {
    await admin?.auditEvent.deleteMany({ where: { action: 'reconnect.test' } })
    await admin?.$disconnect()
    await client?.$disconnect()
  })

  it('answers every read', async () => {
    const reads = Array.from({ length: 24 }, (_, index) =>
      index % 2
        ? prisma.$queryRaw`SELECT 1 AS one`
        : prisma.user.findUnique({ where: { id: 'nobody' } })
    )
    expect(await Promise.all(reads)).toEqual(
      reads.map((_, index) => (index % 2 ? [{ one: 1 }] : null))
    )
  })

  it('stores an audit row, and counts a view', async () => {
    const event = { action: 'reconnect.test', category: 'files' }
    const [row] = await Promise.all([
      prisma.auditEvent.create({ data: { ...event, outcome: 'success' } }),
      // P2025 is the database's own answer: there is no such file.
      expect(
        prisma.file.update({
          where: { id: 'nobody' },
          data: { views: { increment: 1 } },
        })
      ).rejects.toMatchObject({ code: 'P2025' }),
    ])
    expect(await admin.auditEvent.findMany({ where: event })).toEqual([row])
  })

  it.each([
    [
      'another write',
      () =>
        prisma.user.updateMany({ where: { id: 'nobody' }, data: { name: '' } }),
      { count: 0 },
    ],
    [
      'a read that locks rows',
      () =>
        prisma.$queryRaw`SELECT "id" FROM "User" WHERE "id" = 'nobody' FOR UPDATE`,
      [],
    ],
  ])('sends %s only once, and the next one works', async (_, send, answer) => {
    await expect(send()).rejects.toMatchObject({ code: 'P1017' })
    expect(await send()).toEqual(answer)
  })
})
