// Runs under Bun, outside Vitest, with the direct pool on: one scenario of
// __tests__/database/direct-pool-runtime.test.ts per process, against a
// disposable database. Prints one `RESULT <json>` line.
import { GET as follow } from '@/app/(shorturl)/u/[shortCode]/route'

import { auditSettled } from '@/lib/audit'
import { closePgPool, viaDirectPool } from '@/lib/database/pg'
import { prisma } from '@/lib/database/prisma'
import { findFile } from '@/lib/files/delivery'

// Each connection's idle limit, in the order the pool opens them. Bun gets
// any limit as one second, so a test needn't wait for 30.
const idleTimeouts: number[] = []
const { SQL } = Bun
Bun.SQL = function (options: { idleTimeout: number }) {
  idleTimeouts.push(options.idleTimeout)
  return new SQL({ ...options, idleTimeout: Math.min(options.idleTimeout, 1) })
} as unknown as typeof SQL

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
    const backend = () =>
      viaDirectPool(
        async (query) => (await query('SELECT pg_backend_pid() AS pid', []))[0],
        async () => null
      )
    const first = await backend()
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
    result.idleTimeouts = idleTimeouts
    await Bun.sleep(2500)
    result.connectionsAfterIdle = await connections()
    result.sameConnection = Bun.deepEquals(await backend(), first)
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
