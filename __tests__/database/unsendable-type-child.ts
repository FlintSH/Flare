// Runs under Bun, outside Vitest, with the direct pool on: the `raw` case of
// direct-pool-runtime.test.ts, against a disposable database. Prints one
// `RESULT <json>` line.
import { GET as raw } from '@/app/(raw)/[userUrlId]/[filename]/raw/route'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { auditSettled } from '@/lib/audit'
import { closePgPool, viaDirectPool } from '@/lib/database/pg'
import { prisma } from '@/lib/database/prisma'

const tag = `ut${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
const result: Record<string, unknown> = {}

const viaPool = () =>
  viaDirectPool(
    async () => true,
    async () => false
  )

async function open() {
  const response = await raw(
    new Request(`http://localhost/${tag}/hello.txt/raw`),
    { params: Promise.resolve({ userUrlId: tag, filename: 'hello.txt' }) }
  )
  return [
    response.status,
    response.headers.get('content-type'),
    await response.text(),
  ]
}

// Stored files are found from the working directory.
const home = mkdtempSync(join(tmpdir(), 'flare-unsendable-type-'))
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
    mimeType: 'текст/html\r\nx: y',
    size: 5,
    userId: tag,
  },
})

try {
  for (let i = 0; i < 300 && !(await viaPool()); i++) await Bun.sleep(25)
  result.answers = [await open(), await open(), await open()]
  // Only the shortcut for a file already in memory asks this.
  result.fromMemory = await viaDirectPool(
    async (query) =>
      (
        await query(
          `SELECT 1 FROM pg_prepared_statements
           WHERE statement LIKE '%sync_off AS MATERIALIZED%'`,
          []
        )
      ).length > 0,
    async () => false
  )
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
