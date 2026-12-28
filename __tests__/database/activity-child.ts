// Runs under Bun, outside Vitest, with the direct pool on, for
// direct-pool-runtime.test.ts: what noting activity does while somebody else
// has the rows of two sessions and a token locked. Prints one `RESULT <json>`
// line.
import { getAuthenticatedUser } from '@/lib/auth/api-auth'
import { noteSessionActivity } from '@/lib/auth/sessions'
import { closePgPool, viaDirectPool } from '@/lib/database/pg'
import { prisma } from '@/lib/database/prisma'
import { hashApiToken } from '@/lib/integrations/tokens'

const tag = `ac${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
const hourAgo = new Date(Date.now() - 3_600_000)
const result: Record<string, unknown> = {}

const pool = () =>
  viaDirectPool(
    async () => true,
    async () => false
  )

const signIn = () =>
  prisma.browserSession.create({
    data: {
      userId: tag,
      sessionVersion: 1,
      authMethod: 'credentials',
      lastSeenAt: hourAgo,
      expiresAt: new Date(Date.now() + 60_000),
    },
  })

const noted = async () => ({
  sessions: await prisma.browserSession.count({
    where: { userId: tag, lastSeenAt: { gt: hourAgo } },
  }),
  tokens: await prisma.apiToken.count({
    where: { userId: tag, lastUsedAt: { gt: hourAgo } },
  }),
})

try {
  await prisma.user.create({
    data: { id: tag, name: tag, urlId: tag, uploadToken: tag },
  })
  const free = await signIn()
  const locked = [await signIn(), await signIn()]
  const secret = `flr_${tag}`
  await prisma.apiToken.create({
    data: {
      userId: tag,
      name: tag,
      hash: hashApiToken(secret),
      scopes: ['files:read'],
      lastUsedAt: hourAgo,
    },
  })
  const noteLocked = () =>
    Promise.all([
      ...locked.map(noteSessionActivity),
      getAuthenticatedUser(
        new Request('http://localhost/api/files', {
          headers: { authorization: `Bearer ${secret}` },
        })
      ),
    ])
  while (!(await pool())) await Bun.sleep(25)

  // Deleting a large account holds its sessions and tokens for seconds.
  await prisma.$transaction(
    async (tx) => {
      const ids = locked.map(({ id }) => id)
      await tx.$queryRaw`SELECT 1 FROM "BrowserSession" WHERE "id" = ANY(${ids}) FOR UPDATE`
      await tx.$queryRaw`SELECT 1 FROM "ApiToken" WHERE "userId" = ${tag} FOR UPDATE`
      const tooLate = Bun.sleep(3000).then(() => false)
      result.answeredWhileLocked = await Promise.all(
        [noteLocked(), noteSessionActivity(free)].map((writes) =>
          Promise.race([writes.then(() => true), tooLate])
        )
      )
      result.notedWhileLocked = await noted()
    },
    { timeout: 20_000 }
  )
  await noteLocked()
  result.notedAfterwards = await noted()
} catch (error) {
  result.error = error instanceof Error ? error.message : String(error)
} finally {
  await prisma.user.deleteMany({ where: { id: tag } })
  await closePgPool()
  await prisma.$disconnect()
}

console.log(`RESULT ${JSON.stringify(result)}`)
process.exit(0)
