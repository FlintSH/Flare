// Runs under Bun, outside Vitest, with the direct pool on: one scenario of
// __tests__/database/direct-pool-runtime.test.ts per process, against a
// disposable database. Prints one `RESULT <json>` line.
import { GET as follow } from '@/app/(shorturl)/u/[shortCode]/route'

import { auditSettled } from '@/lib/audit'
import { getConfig } from '@/lib/config'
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
    uploadOptions: { expiresAt: '2026-01-01T10:00:00.000Z' },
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
  const select = { id: true, name: true, uploadOptions: true } as const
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

  if (scenario === 'reads') {
    // A share page's file with its owner, read both ways.
    const shared = {
      ...select,
      uploadedAt: true,
      uploadOptions: true,
      user: { select: { name: true, image: false, preferences: true } },
    } as const
    await prisma.user.update({
      where: { id: tag },
      data: {
        name: `O'Neil "é" 😀`,
        vanityId: `${tag}v`,
        preferences: {
          embed: { title: '\u2028 \\ "q"' },
          n: [1.5, null, true],
        },
      },
    })
    const owned = { userUrlId: `${tag}v`, filename: 'hello.txt' }
    result.shared = await findFile(owned, shared)
    result.sharedWithPrisma = await prisma.file.findUnique({
      where: { id: `${tag}f` },
      select: shared,
    })

    // Settings saved by another process show in the next read.
    const setting = async (value: unknown) => {
      await prisma.$executeRaw`
        UPDATE "Config" SET "value" = jsonb_set("value", '{settings,general,credits,showFooter}', ${JSON.stringify(value)}::jsonb)`
      return (await getConfig()).settings.general.credits.showFooter
    }
    await getConfig()
    result.settings = [await setting(false), await setting(true)]
    // Settings the schema refuses are not the pool's failure.
    result.unreadable = await setting('no').catch(() => 'refused')
    await prisma.config.deleteMany()

    result.onPool = await viaDirectPool(
      async (query) =>
        (
          await query<{ statement: string }>(
            'SELECT statement FROM pg_prepared_statements',
            []
          )
        ).map((row) => row.statement),
      async () => []
    )
  }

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
