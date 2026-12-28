// Runs under Bun, outside Vitest, with the direct pool on: the `page` and
// `raw` cases of direct-pool-runtime.test.ts, against a disposable database.
// Prints one `RESULT <json>` line.
import { createApp } from '@/server/app'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { auditSettled } from '@/lib/audit'
import { countsSettled } from '@/lib/database/counts'
import { closePgPool, viaDirectPool } from '@/lib/database/pg'
import { prisma } from '@/lib/database/prisma'

/** While set, a lookup that counts runs, but its answer never arrives. */
let breaking = false
let broken = 0
const { SQL } = Bun
Bun.SQL = function (options: object) {
  const client = new SQL(options)
  const unsafe = client.unsafe.bind(client)
  client.unsafe = (async (text: string, values: unknown[]) => {
    const rows = await unsafe(text, values)
    if (!breaking || !text.includes('SET "views"')) return rows
    broken++
    throw Object.assign(new Error('Connection closed'), {
      code: 'ERR_POSTGRES_CONNECTION_CLOSED',
    })
  }) as unknown as typeof client.unsafe
  return client
} as unknown as typeof SQL

const tag = `lv${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
const link = `/${tag}/hello.txt${process.argv[2] === 'raw' ? '/raw' : ''}`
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

/** How a visit is answered, and the views it adds. */
async function visit() {
  const before = await views()
  const response = await app.request(`http://localhost${link}`)
  await response.text()
  return [response.status, (await views()) - before]
}

// Stored files are found from the working directory.
const home = mkdtempSync(join(tmpdir(), 'flare-lost-view-'))
process.chdir(home)
mkdirSync(join(home, 'uploads', tag), { recursive: true })
writeFileSync(join(home, 'uploads', tag, 'hello.txt'), 'hello')
await prisma.user.create({
  data: { id: tag, name: tag, urlId: tag, uploadToken: tag },
})
await prisma.file.create({
  data: {
    id: tag,
    name: 'hello.txt',
    urlPath: `/${tag}/hello.txt`,
    path: `uploads/${tag}/hello.txt`,
    mimeType: 'text/plain',
    size: 5,
    userId: tag,
  },
})

try {
  await untilPool()
  // The first visit reads the settings and the file. The next ones count in
  // the lookup.
  await visit()
  result.ordinary = await visit()
  breaking = true
  result.unanswered = await visit()
  result.broken = broken
} catch (error) {
  result.error = error instanceof Error ? error.message : String(error)
} finally {
  await auditSettled()
  await prisma.file.deleteMany({ where: { userId: tag } })
  await prisma.user.delete({ where: { id: tag } })
  await closePgPool()
  await prisma.$disconnect()
  rmSync(home, { recursive: true, force: true })
}

console.log(`RESULT ${JSON.stringify(result)}`)
process.exit(0)
