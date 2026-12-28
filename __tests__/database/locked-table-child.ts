// Runs under Bun, outside Vitest, with the direct pool on: visitors on a share
// page while another connection locks the file table, for
// direct-pool-runtime.test.ts. Prints one `RESULT <json>` line.
import { getConfig } from '@/lib/config'
import { countFile, countsSettled } from '@/lib/database/counts'
import { closePgPool, viaDirectPool } from '@/lib/database/pg'
import { prisma } from '@/lib/database/prisma'
import { findShareFileWithViewCount } from '@/lib/files/delivery'

if (process.argv[2] === 'pooler') {
  // PgBouncer refuses a login with a setting it doesn't know.
  const { SQL } = Bun
  const refused = Object.assign(new Error('unsupported startup parameter'), {
    code: 'ERR_POSTGRES_SERVER_ERROR',
    errno: '08P01',
    severity: 'FATAL',
  })
  Bun.SQL = function (options: { connection?: Record<string, string> }) {
    return options.connection?.lock_timeout
      ? { unsafe: () => Promise.reject(refused), close: async () => {} }
      : new SQL(options)
  } as unknown as typeof SQL
}

const tag = `lt${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
const result: Record<string, unknown> = {}

const onPool = () =>
  viaDirectPool(
    async (query) => (await query('SELECT 1', []), true),
    async () => false
  )

/** Looks the file up and counts the view, as its page does. */
async function visit() {
  const { file, viewCounted } = await findShareFileWithViewCount(
    { userUrlId: tag, filename: 'hello.txt' },
    { id: true }
  )
  if (!viewCounted) await countFile(file!.id, 'views')
  return viewCounted
}

/**
 * How long 12 visitors, and a read of something else beside them, wait while
 * the file table is locked. The lock ends after 8 seconds at the latest.
 */
async function visitWhileLocked(mode: string) {
  const { visits, read, ...waited } = await prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(`LOCK TABLE "File" IN ${mode} MODE`)
      const started = Date.now()
      const visits = Promise.all(Array.from({ length: 12 }, visit))
      const read = onPool()
      const waitFor = async (answer: Promise<unknown>) => {
        await Promise.race([answer, Bun.sleep(started + 8000 - Date.now())])
        return Date.now() - started
      }
      const readMs = await waitFor(read)
      // Nobody can look the file up while reads are locked out too.
      const visitsMs = mode === 'SHARE' ? await waitFor(visits) : 0
      return { visits, read, readMs, visitsMs }
    },
    { timeout: 20_000 }
  )
  await Promise.all([visits, read])
  await countsSettled()
  return waited
}

await prisma.user.create({
  data: { id: tag, name: tag, urlId: tag, uploadToken: tag },
})
const { id } = await prisma.file.create({
  data: {
    name: 'hello.txt',
    urlPath: `/${tag}/hello.txt`,
    path: `uploads/${tag}/hello.txt`,
    mimeType: 'text/plain',
    size: 5,
    userId: tag,
  },
})

try {
  // The first call may create the settings. The next one keeps their revision.
  await getConfig()
  await getConfig()
  for (let i = 0; i < 300 && !(await onPool()); i++) await Bun.sleep(25)
  result.onPool = await onPool()
  result.countedInLookup = await visit()

  if (process.argv[2] === 'locked-table') {
    result.writesLocked = await visitWhileLocked('SHARE')
    result.readsLocked = await visitWhileLocked('ACCESS EXCLUSIVE')
  }
  result.views = (await prisma.file.findUniqueOrThrow({ where: { id } })).views
} catch (error) {
  result.error = error instanceof Error ? error.message : String(error)
} finally {
  await prisma.file.deleteMany({ where: { userId: tag } })
  await prisma.user.delete({ where: { id: tag } })
  await closePgPool()
  await prisma.$disconnect()
}

console.log(`RESULT ${JSON.stringify(result)}`)
process.exit(0)
