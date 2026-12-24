// Runs under Bun, outside Vitest, with the direct pool on: one scenario of
// __tests__/database/direct-pool-runtime.test.ts per process, against a
// disposable database. Prints one `RESULT <json>` line.
import { GET as follow } from '@/app/(shorturl)/u/[shortCode]/route'

import { auditSettled } from '@/lib/audit'
import { closePgPool, viaDirectPool } from '@/lib/database/pg'
import { prisma } from '@/lib/database/prisma'
import { findFile } from '@/lib/files/delivery'

const scenario = process.argv[2]
const tag = `dp${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
const result: Record<string, unknown> = { scenario }

const viaPool = () =>
  viaDirectPool(
    async () => true,
    async () => false
  )

/** Waits until requests go through the direct pool. */
async function untilPool(limitMs: number): Promise<number | null> {
  const started = Date.now()
  while (Date.now() - started < limitMs) {
    if (await viaPool()) return Date.now() - started
    await Bun.sleep(25)
  }
  return null
}

async function open(shortCode: string) {
  const started = Date.now()
  const response = await follow(
    new Request(`http://localhost/u/${shortCode}`),
    { params: Promise.resolve({ shortCode }) }
  )
  return {
    status: response.status,
    location: response.headers.get('location'),
    ms: Date.now() - started,
  }
}

const connections = async () => {
  const [row] = await prisma.$queryRawUnsafe<{ n: number }[]>(
    `SELECT count(*)::int AS n FROM pg_stat_activity
     WHERE datname = current_database() AND application_name = $1`,
    `flare-direct-pool-${scenario}`
  )
  return row.n
}

await prisma.user.create({
  data: { id: tag, name: tag, urlId: tag, uploadToken: tag },
})
await prisma.file.create({
  data: {
    id: `${tag}f`,
    name: 'hello.txt',
    urlPath: `/${tag}/hello.txt`,
    path: `uploads/${tag}/hello.txt`,
    mimeType: 'text/plain',
    size: 5,
    userId: tag,
  },
})
await prisma.shortenedUrl.create({
  data: {
    shortCode: tag,
    targetUrl: 'https://example.com/😀/ünï?q=a b',
    userId: tag,
  },
})

try {
  const select = { id: true, name: true } as const
  // The first requests go through Prisma while the pool connects.
  result.firstRedirect = await open(tag)
  result.firstFile = await findFile({ id: `${tag}f` }, select)
  result.readyAfterMs = await untilPool(
    scenario === 'unsupported' ? 1500 : 8000
  )
  result.redirect = await open(tag)
  result.file = await findFile(
    { userUrlId: tag, filename: 'hello.txt' },
    select
  )

  if (scenario === 'fallback') {
    // An ordinary query error: Prisma answers, the pool stays in use.
    result.afterQueryError = await viaDirectPool(
      async (query) => (await query('SELECT 1 / 0 AS n', []), 'pool'),
      async () => 'prisma'
    )
    result.poolAfterQueryError = await viaPool()
    // The pool's own connection ends: Prisma answers and the pool pauses.
    result.afterLostConnection = await viaDirectPool(
      async (query) => (
        await query('SELECT pg_terminate_backend(pg_backend_pid())', []),
        'pool'
      ),
      async () => 'prisma'
    )
    result.poolAfterLostConnection = await viaPool()
    result.fileWhilePaused = await findFile({ id: `${tag}f` }, select)
  }

  if (scenario === 'counts') {
    const { countFile, countsSettled } = await import('@/lib/database/counts')
    const totals = async () => {
      const [file, other, link] = await Promise.all([
        prisma.file.findUniqueOrThrow({ where: { id: `${tag}f` } }),
        prisma.file.findUniqueOrThrow({ where: { id: `${tag}g` } }),
        prisma.shortenedUrl.findUniqueOrThrow({ where: { shortCode: tag } }),
      ])
      return {
        locked: [file.views, file.downloads],
        free: [other.views, other.downloads],
        clicks: link.clicks,
      }
    }
    await prisma.file.create({
      data: {
        id: `${tag}g`,
        name: 'other.txt',
        urlPath: `/${tag}/other.txt`,
        path: `uploads/${tag}/other.txt`,
        mimeType: 'text/plain',
        size: 5,
        userId: tag,
      },
    })
    await prisma.$transaction(
      async (tx) => {
        await tx.file.update({
          where: { id: `${tag}f` },
          data: { name: 'edited.txt' },
        })
        const started = Date.now()
        await Promise.all(
          Array.from({ length: 40 }, async (_, i) => {
            await countFile(`${tag}f`, 'views')
            await countFile(`${tag}g`, i % 4 ? 'views' : 'downloads')
            await open(tag)
          })
        )
        result.whileLockedMs = Date.now() - started
        result.whileLocked = await totals()
      },
      { timeout: 20_000 }
    )
    await countsSettled()
    result.totals = await totals()

    // Writes that wait share two connections and don't hold up a read.
    const waiting = Promise.all(
      [1, 2, 3, 4].map(() =>
        viaDirectPool(
          (query) =>
            query<{ pid: number }>(
              'SELECT pg_backend_pid() AS pid, pg_sleep(0.75)::text',
              [],
              'write'
            ),
          async () => []
        )
      )
    )
    const started = Date.now()
    await findFile({ id: `${tag}f` }, select)
    result.readBesideWritesMs = Date.now() - started
    result.writeConnections = new Set(
      (await waiting).flat().map(({ pid }) => pid)
    ).size
    // The statements' own setting ended with them.
    result.commitSetting = await viaDirectPool(
      (query) =>
        query(`SELECT current_setting('synchronous_commit') AS v`, [], 'write'),
      async () => []
    )

    await auditSettled()
    const events = await prisma.auditEvent.findMany({
      where: { targetType: 'link', targetName: tag },
    })
    result.events = events.length
    result.event = events[0]
    result.eventAgeMs =
      Date.now() - Math.max(...events.map(({ createdAt }) => +createdAt))
  }

  if (scenario === 'lost-write') {
    // The pool saves a click, then its connection ends before the answer
    // arrives: the write's own fallback runs, not the one that counts again.
    const clicks = async () =>
      (
        await prisma.shortenedUrl.findUniqueOrThrow({
          where: { shortCode: tag },
        })
      ).clicks
    const before = await clicks()
    result.afterLostConnection = await viaDirectPool(
      async (query) => {
        await query(
          `UPDATE "ShortenedUrl" SET "clicks" = "clicks" + 1
           WHERE "shortCode" = $1`,
          [tag]
        )
        await query('SELECT pg_terminate_backend(pg_backend_pid())', [])
        return 'pool'
      },
      async () => 'counted again',
      async () => 'looked up'
    )
    result.clicksAdded = (await clicks()) - before
    result.poolAfterLostConnection = await viaPool()
  }

  if (scenario === 'lazy') {
    // Whatever the requests above opened has closed.
    await auditSettled()
    await Bun.sleep(2500)
    await viaDirectPool(
      async (query) => query('SELECT 1', []),
      async () => []
    )
    result.connectionsAfterReady = await connections()
    await Promise.all(
      Array.from({ length: 12 }, () =>
        viaDirectPool(
          async (query) => query('SELECT pg_sleep(0.3)', []),
          async () => []
        )
      )
    )
    result.connectionsAfterBurst = await connections()
    await Bun.sleep(2500)
    result.connectionsAfterIdle = await connections()
  }

  const link = await prisma.shortenedUrl.findUniqueOrThrow({
    where: { shortCode: tag },
  })
  result.clicks = link.clicks
} catch (error) {
  result.error = error instanceof Error ? error.message : String(error)
} finally {
  await auditSettled()
  await prisma.shortenedUrl.deleteMany({ where: { userId: tag } })
  await prisma.file.deleteMany({ where: { userId: tag } })
  await prisma.user.delete({ where: { id: tag } })
  await closePgPool()
  await prisma.$disconnect()
}

console.log(`RESULT ${JSON.stringify(result)}`)
process.exit(0)
