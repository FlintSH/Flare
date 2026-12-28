// Runs under Bun, outside Vitest, with the direct pool on: the `page-views`
// case of direct-pool-runtime.test.ts, against a disposable database. Prints
// one `RESULT <json>` line.
import { createApp } from '@/server/app'

import { auditSettled } from '@/lib/audit'
import { countsSettled } from '@/lib/database/counts'
import { closePgPool, viaDirectPool } from '@/lib/database/pg'
import { prisma } from '@/lib/database/prisma'

const tag = `pv${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
const result: Record<string, unknown> = {}
const app = createApp()

async function untilPool() {
  const viaPool = () =>
    viaDirectPool(
      async () => true,
      async () => false
    )
  for (let i = 0; i < 300 && !(await viaPool()); i++) await Bun.sleep(25)
}

async function views() {
  await countsSettled()
  return (await prisma.file.findUniqueOrThrow({ where: { id: tag } })).views
}

/** How a request for the file's page is answered, and the views it adds. */
async function open(method: string) {
  const before = await views()
  const { status } = await app.request(`http://localhost/${tag}/hello.bin`, {
    method,
  })
  return [status, (await views()) - before]
}

await prisma.user.create({
  data: { id: tag, name: tag, urlId: tag, uploadToken: tag },
})
await prisma.file.create({
  data: {
    id: tag,
    name: 'hello.bin',
    urlPath: `/${tag}/hello.bin`,
    path: `uploads/${tag}/hello.bin`,
    mimeType: 'application/octet-stream',
    size: 5,
    userId: tag,
  },
})

try {
  await untilPool()
  // The first visit reads the settings. The next ones count in the lookup.
  result.first = await open('GET')
  result.get = await open('GET')
  result.head = await open('HEAD')
} catch (error) {
  result.error = error instanceof Error ? error.message : String(error)
} finally {
  await auditSettled()
  await prisma.file.deleteMany({ where: { userId: tag } })
  await prisma.user.delete({ where: { id: tag } })
  await closePgPool()
  await prisma.$disconnect()
}

console.log(`RESULT ${JSON.stringify(result)}`)
process.exit(0)
