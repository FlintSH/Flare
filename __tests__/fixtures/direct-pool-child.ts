// Runs under Bun, outside Vitest, with the direct pool on: one scenario of
// __tests__/database/direct-pool-runtime.test.ts per process, against a
// disposable database. Prints one `RESULT <json>` line.
import { GET as follow } from '@/app/(shorturl)/u/[shortCode]/route'

import { auditSettled } from '@/lib/audit'
import { getConfig } from '@/lib/config'
import { closePgPool, viaDirectPool } from '@/lib/database/pg'
import { prisma } from '@/lib/database/prisma'
import { findFile } from '@/lib/files/delivery'
import { saveThumbnail, savedThumbnail } from '@/lib/files/saved-thumbnails'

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
  // A click opens a connection for writes, which `lazy` doesn't count.
  if (scenario === 'lazy') return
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

  if (scenario === 'sign-in') {
    const { accountSelect, loadAccount } = await import('@/lib/auth/account')
    const { getAuthenticatedUser } = await import('@/lib/auth/api-auth')
    const { sessionFor } = await import('@/lib/auth/server')
    const { hashApiToken } = await import('@/lib/integrations/tokens')

    // Not a permission of the role everyone holds.
    const permission = 'content.read'
    const role = await prisma.role.create({
      data: { name: `"${tag}, é`, position: 7, permissions: [permission] },
    })
    const user = { id: tag }
    const changeUser = (data: object) =>
      prisma.user.update({ where: user, data })
    await changeUser({
      email: `${tag}@flare.test`,
      emailVerified: new Date('2026-03-29T01:30:00.123Z'),
      storageUsed: 12.25,
      roles: { connect: { id: role.id } },
    })
    const session = await prisma.browserSession.create({
      data: {
        userId: tag,
        sessionVersion: 1,
        authMethod: 'credentials',
        expiresAt: new Date(Date.now() + 60_000),
      },
    })
    const secret = `flr_${tag}`
    const token = await prisma.apiToken.create({
      data: {
        userId: tag,
        name: tag,
        hash: hashApiToken(secret),
        scopes: ['files:read'],
        // Not options an upload could read, which is not the pool's failure.
        uploadOptions: { expiresIn: { never: 1 } },
      },
    })

    const { roles, ...row } = await prisma.user.findUniqueOrThrow({
      where: user,
      select: accountSelect,
    })
    result.account = await loadAccount(user)
    result.accountWithPrisma = { ...row, roles }
    const bySession = async () => {
      const found = await sessionFor({
        id: tag,
        sessionId: session.id,
        sessionVersion: 1,
        authMethod: 'credentials',
      })
      return (
        found && {
          expires: found.expires,
          may: found.user.permissions.includes(permission),
        }
      )
    }
    const byToken = async () => {
      const found = await getAuthenticatedUser(
        new Request('http://localhost/api/files', {
          headers: { authorization: `Bearer ${secret}` },
        })
      )
      return (
        found && {
          may: found.permissions.includes(permission),
          token: found.apiToken,
        }
      )
    }
    result.expires = session.expiresAt.toISOString()
    result.allowed = [await bySession(), await byToken()]

    // Each change counts for the next request, and so does taking it back.
    const past = new Date(Date.now() - 1)
    const changeSession = (data: object) =>
      prisma.browserSession.update({ where: { id: session.id }, data })
    const changeToken = (data: object) =>
      prisma.apiToken.update({ where: { id: token.id }, data })
    const { expiresAt } = session
    const changes: [
      string,
      () => Promise<unknown>,
      () => Promise<unknown>,
      () => Promise<unknown>,
    ][] = [
      [
        'session revoked',
        () => changeSession({ revokedAt: past }),
        () => changeSession({ revokedAt: null }),
        bySession,
      ],
      [
        'session expired',
        () => changeSession({ expiresAt: past }),
        () => changeSession({ expiresAt }),
        bySession,
      ],
      [
        'signed out everywhere',
        () => changeUser({ sessionVersion: 2 }),
        () => changeUser({ sessionVersion: 1 }),
        bySession,
      ],
      [
        'passkey required',
        () => changeUser({ passkeyRequired: true }),
        () => changeUser({ passkeyRequired: false }),
        bySession,
      ],
      [
        'token revoked',
        () => changeToken({ revokedAt: past }),
        () => changeToken({ revokedAt: null }),
        byToken,
      ],
      [
        'token expired',
        () => changeToken({ expiresAt: past }),
        () => changeToken({ expiresAt: null }),
        byToken,
      ],
      [
        'token scope removed',
        () => changeToken({ scopes: ['links:read'] }),
        () => changeToken({ scopes: ['files:read'] }),
        byToken,
      ],
    ]
    const refused: Record<string, unknown> = {}
    for (const [name, change, undo, ask] of changes) {
      await change()
      const without = await ask()
      await undo()
      refused[name] = [without, (await ask()) !== null]
    }
    result.refused = refused
    await changeUser({ roles: { disconnect: { id: role.id } } })
    result.withoutRole = [await bySession(), await byToken()]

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
    await prisma.role.delete({ where: { id: role.id } })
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

  if (scenario === 'lists') {
    const { comparePages, createLibrary, poolBesideWaitingLists, poolPlans } =
      await import('./library-pages')
    await createLibrary(tag)
    result.pages = await comparePages(tag)
    result.plans = await poolPlans(tag)
    result.poolBesideWaitingLists = await poolBesideWaitingLists(tag)
  }

  const link = await prisma.shortenedUrl.findUniqueOrThrow({
    where: { shortCode: tag },
  })
  result.clicks = link.clicks

  if (scenario === 'thumbnail') {
    const file = { id: `${tag}f`, path: `uploads/${tag}/hello.txt` }
    const saved = async (path = file.path, width = 384) =>
      (await savedThumbnail({ ...file, path }, width))?.toString()
    await saveThumbnail(file, 384, Buffer.from('first'))
    await saveThumbnail(file, 384, Buffer.from('second'))
    result.saved = await saved()
    result.otherWidth = await saved(file.path, 640)
    result.otherPath = await saved('uploads/moved.txt')
    // The table can't be read: Prisma is asked too, and there is no copy.
    await prisma.$executeRaw`ALTER TABLE "Thumbnail" RENAME TO "Away"`
    result.unreadable = await saved()
    await prisma.$executeRaw`ALTER TABLE "Away" RENAME TO "Thumbnail"`
    await prisma.file.delete({ where: { id: file.id } })
    result.afterDelete = await saved()
    // A resize that ends after its file is gone leaves nothing behind.
    await saveThumbnail(file, 384, Buffer.from('late'))
    result.rows = await prisma.thumbnail.count({ where: { fileId: file.id } })
  }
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
