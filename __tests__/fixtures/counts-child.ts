// Runs under Bun, outside Vitest, with the direct pool on: the `counts` case
// of __tests__/database/direct-pool-runtime.test.ts, against a disposable
// database. Prints one `RESULT <json>` line.
import { GET as follow } from '@/app/(shorturl)/u/[shortCode]/route'

import { auditSettled } from '@/lib/audit'
import { countFile, countsSettled } from '@/lib/database/counts'
import { closePgPool, viaDirectPool } from '@/lib/database/pg'
import { prisma } from '@/lib/database/prisma'
import { findFile } from '@/lib/files/delivery'

const tag = `ct${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
const [locked, free, full] = ['l', 'f', 'm'].map((name) => `${tag}${name}`)
const result: Record<string, unknown> = {}

async function untilPool() {
  const viaPool = () =>
    viaDirectPool(
      async () => true,
      async () => false
    )
  for (let i = 0; i < 300 && !(await viaPool()); i++) await Bun.sleep(25)
}

const open = () =>
  follow(new Request(`http://localhost/u/${tag}`), {
    params: Promise.resolve({ shortCode: tag }),
  })

/** The direct pool's connections, by the last statement each one ran. */
async function connections() {
  const backends = await prisma.$queryRawUnsafe<{ query: string }[]>(
    `SELECT query FROM pg_stat_activity
     WHERE datname = current_database()
       AND application_name = 'flare-direct-pool-counts'`
  )
  const last = (text: string) =>
    backends.filter(({ query }) => query.startsWith(text)).length
  return {
    probe: last('SELECT 1 FROM "File" LIMIT 0'),
    link: last('SELECT "id", "shortCode", "targetUrl" FROM "ShortenedUrl"'),
    write: last('WITH e AS MATERIALIZED'),
  }
}

async function totals() {
  const [files, link] = await Promise.all([
    prisma.file.findMany({ where: { userId: tag } }),
    prisma.shortenedUrl.findUniqueOrThrow({ where: { shortCode: tag } }),
  ])
  const of = (id: string) => {
    const { views, downloads } = files.find((file) => file.id === id)!
    return [views, downloads]
  }
  return {
    locked: of(locked),
    free: of(free),
    full: of(full),
    clicks: link.clicks,
  }
}

await prisma.user.create({
  data: { id: tag, name: tag, urlId: tag, uploadToken: tag },
})
await prisma.file.createMany({
  data: [locked, free, full].map((id) => ({
    id,
    name: `${id}.txt`,
    urlPath: `/${tag}/${id}.txt`,
    path: `uploads/${tag}/${id}.txt`,
    mimeType: 'text/plain',
    size: 5,
    userId: tag,
    // One view short of the most the column holds.
    views: id === full ? 2_147_483_646 : 0,
  })),
})
await prisma.shortenedUrl.create({
  data: { shortCode: tag, targetUrl: 'https://example.com/', userId: tag },
})

try {
  await untilPool()
  result.connectionsBefore = await connections()
  result.status = (await open()).status
  await auditSettled()
  result.connectionsAfterClick = await connections()

  await prisma.$transaction(
    async (tx) => {
      await tx.file.update({
        where: { id: locked },
        data: { name: 'edited.txt' },
      })
      const started = Date.now()
      await Promise.all(
        Array.from({ length: 40 }, async (_, i) => {
          await countFile(locked, 'views')
          await countFile(full, 'views')
          await countFile(free, i % 4 ? 'views' : 'downloads')
          await open()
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
  await findFile({ id: free }, { id: true })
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

  // PostgreSQL ends the connection of a write it hasn't saved, as it does
  // when it stops.
  let counted: Promise<void> | undefined
  result.ended = await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe('LOCK TABLE "File" IN EXCLUSIVE MODE')
    counted = countFile(free, 'views')
    for (let i = 0; i < 200; i++) {
      await Bun.sleep(25)
      const ended = await tx.$queryRawUnsafe<unknown[]>(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock'
           AND application_name = 'flare-direct-pool-counts'
           AND query LIKE 'WITH e AS MATERIALIZED%'`
      )
      if (ended.length) return ended.length
    }
  })
  await counted
  await countsSettled()
  result.afterEnded = (await totals()).free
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
