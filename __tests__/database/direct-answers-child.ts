// Runs under Bun, outside Vitest: the routes that read who is asking and the
// answer in one query, for direct-pool-runtime.test.ts. The test compares the
// answers with those Prisma gives while the pool is off, so they carry no IDs
// or times of this run. Prints one `RESULT <json>` line.
import { authCookieNames, encodeJwt } from '@/lib/auth/jwt'
import { closePgPool, viaDirectPool } from '@/lib/database/pg'
import { prisma } from '@/lib/database/prisma'
import { hashApiToken } from '@/lib/integrations/tokens'

const ORIGIN = 'http://localhost'
const tag = `da${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
// Visual search finds this file for any words, without its model.
const alike = [{ fileId: `${tag}f1`, score: 1 }]
Bun.plugin({
  name: 'visual matches',
  setup: (build) => {
    build.onLoad({ filter: /[\\/]visual[\\/]search\.ts$/ }, () => ({
      loader: 'ts',
      contents: `
        export const visualMatches = async () => (${JSON.stringify(alike)})
        export const visualMatchIds = async () => []`,
    }))
  },
})
const { GET: list } = await import('@/app/api/files/route')
const { POST: search } = await import('@/app/api/search/route')
const { findOwnContentJson } = await import('@/lib/search/service')
const result: Record<string, unknown> = {}

const viaPool = () =>
  viaDirectPool(
    async () => true,
    async () => false
  )

const permissions = ['files.read', 'links.read']
const role = await prisma.role.create({
  data: { name: tag, position: 7, permissions },
})
await prisma.user.create({
  data: {
    id: tag,
    name: 'Owner',
    email: `${tag}@flare.test`,
    urlId: tag,
    uploadToken: tag,
    roles: { connect: { id: role.id } },
  },
})
await prisma.vaultFolder.create({
  data: {
    id: `${tag}d`,
    userId: tag,
    name: 'Canyon',
    normalizedName: 'canyon',
  },
})
await prisma.vaultTag.create({
  data: { id: `${tag}t`, userId: tag, name: 'Trip', normalizedName: 'trip' },
})
await prisma.file.createMany({
  data: ['canyon "1".png', 'notes.txt', 'canyon 2.png'].map((name, index) => ({
    id: `${tag}f${index}`,
    name,
    urlPath: `/${tag}/${index}`,
    path: `uploads/${tag}/${index}`,
    mimeType: 'image/png',
    size: index + 0.5,
    userId: tag,
    folderId: index ? null : `${tag}d`,
    password: index ? null : 'hash',
    uploadedAt: new Date(`2026-03-0${index + 1}T10:00:00.125Z`),
  })),
})
await prisma.vaultFileTag.create({
  data: { fileId: `${tag}f0`, tagId: `${tag}t` },
})
await prisma.event.create({
  data: {
    type: 'file.schedule-expiration',
    status: 'SCHEDULED',
    scheduledAt: new Date('2099-01-01T00:00:00.000Z'),
    payload: { fileId: `${tag}f2`, action: 'SET_PRIVATE' },
  },
})
await prisma.shortenedUrl.create({
  data: {
    id: `${tag}s`,
    shortCode: tag,
    targetUrl: 'https://example.com/canyon',
    userId: tag,
    createdAt: new Date('2026-03-01T10:00:00.125Z'),
  },
})
const expiresAt = new Date(Date.now() + 600_000)
const session = await prisma.browserSession.create({
  data: {
    userId: tag,
    sessionVersion: 1,
    authMethod: 'credentials',
    expiresAt,
  },
})
const secret = `flr_${tag}`
const token = await prisma.apiToken.create({
  data: {
    userId: tag,
    name: tag,
    hash: hashApiToken(secret),
    scopes: ['files:read'],
  },
})

const cookie = {
  cookie: `${authCookieNames(false).sessionToken}=${await encodeJwt({
    token: { id: tag, sessionId: session.id, sessionVersion: 1 },
  })}`,
}
const bearer = { authorization: `Bearer ${secret}` }

/** What a client gets, with this run's IDs taken out. */
async function answer(response: Response) {
  const body = (await response.text()).replaceAll(tag, 'OWNER')
  return {
    status: response.status,
    type: response.headers.get('content-type'),
    cache: response.headers.get('cache-control'),
    body: JSON.parse(body) as unknown,
  }
}
const listed = async (headers: Record<string, string>, query = '') =>
  answer(await list(new Request(`${ORIGIN}/api/files${query}`, { headers })))
const found = async (q: string) =>
  answer(
    await search(
      new Request(`${ORIGIN}/api/search`, {
        method: 'POST',
        headers: {
          ...cookie,
          origin: ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ q }),
      })
    )
  )

try {
  const started = Date.now()
  while (!(await viaPool()) && Date.now() - started < 2000) await Bun.sleep(25)
  result.onPool = await viaPool()

  result.answers = {
    'session, list': await listed(cookie),
    'session, page': await listed(cookie, '?limit=1&page=2&sortBy=largest'),
    'session, filtered': await listed(cookie, '?search=canyon'),
    'token, list': await listed(bearer),
    'token, filtered': await listed(bearer, `?tag=${tag}t`),
    'session, search': await found('canyon'),
    'session, two letters': await found('ca'),
    'search without a sign-in to read': JSON.parse(
      (
        await findOwnContentJson({ id: tag, permissions }, 'canyon', tag)
      ).replaceAll(tag, 'OWNER')
    ) as unknown,
  }

  // Access taken away counts for the next request, and so does giving it back.
  const past = new Date(Date.now() - 1)
  const changeSession = (data: object) =>
    prisma.browserSession.update({ where: { id: session.id }, data })
  const changeUser = (data: object) =>
    prisma.user.update({ where: { id: tag }, data })
  const changeToken = (data: object) =>
    prisma.apiToken.update({ where: { id: token.id }, data })
  const changes: [string, () => Promise<unknown>, () => Promise<unknown>][] = [
    [
      'session revoked',
      () => changeSession({ revokedAt: past }),
      () => changeSession({ revokedAt: null }),
    ],
    [
      'session expired',
      () => changeSession({ expiresAt: past }),
      () => changeSession({ expiresAt }),
    ],
    [
      'signed out everywhere',
      () => changeUser({ sessionVersion: 2 }),
      () => changeUser({ sessionVersion: 1 }),
    ],
    [
      'passkey required',
      () => changeUser({ passkeyRequired: true }),
      () => changeUser({ passkeyRequired: false }),
    ],
    [
      'token expired',
      () => changeToken({ expiresAt: past }),
      () => changeToken({ expiresAt: null }),
    ],
  ]
  const asked = async () => {
    const answers = [
      await listed(cookie),
      await found('canyon'),
      await listed(bearer),
    ]
    return answers.map(({ status }) => status)
  }
  const refused: Record<string, unknown> = {}
  for (const [name, change, undo] of changes) {
    await change()
    const without = await asked()
    await undo()
    refused[name] = [without, await asked()]
  }
  result.refused = refused
} catch (error) {
  result.error = error instanceof Error ? error.message : String(error)
} finally {
  await prisma.event.deleteMany({
    where: { payload: { path: ['fileId'], equals: `${tag}f2` } },
  })
  await prisma.user.delete({ where: { id: tag } })
  await prisma.role.delete({ where: { id: role.id } })
  await closePgPool()
  await prisma.$disconnect()
}

console.log(`RESULT ${JSON.stringify(result)}`)
process.exit(0)
