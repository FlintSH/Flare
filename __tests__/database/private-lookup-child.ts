// Runs under Bun, outside Vitest, with the direct pool on: the
// `private-lookup` case of direct-pool-runtime.test.ts, against a disposable
// database. Prints one `RESULT <json>` line.
import { createApp } from '@/server/app'

import { auditSettled } from '@/lib/audit'
import { closePgPool, viaDirectPool } from '@/lib/database/pg'
import { prisma } from '@/lib/database/prisma'

/** The statements the pool sends, without the ones that only log. */
const asked: string[] = []
const { SQL } = Bun
Bun.SQL = function (options: object) {
  const client = new SQL(options)
  const unsafe = client.unsafe.bind(client)
  client.unsafe = ((text: string, values: unknown[]) => {
    if (!text.includes('"AuditEvent"')) asked.push(text)
    return unsafe(text, values)
  }) as typeof client.unsafe
  return client
} as unknown as typeof SQL

const tag = `pl${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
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

/** The answer's status and what the database was asked for it. */
async function open(path: string, agent = 'Firefox') {
  asked.length = 0
  const { status } = await app.request(`http://localhost${path}`, {
    headers: { 'user-agent': agent },
  })
  return { status, asked: asked.toSorted() }
}

await prisma.user.create({
  data: {
    id: tag,
    name: tag,
    urlId: tag,
    vanityId: `v-${tag}`,
    uploadToken: tag,
  },
})
await prisma.file.create({
  data: {
    id: tag,
    name: 'tax-return.bin',
    urlPath: `/${tag}/tax-return.bin`,
    path: `uploads/${tag}/tax-return.bin`,
    mimeType: 'application/octet-stream',
    size: 5,
    userId: tag,
    visibility: 'PRIVATE',
  },
})

try {
  await untilPool()
  await open(`/${tag}/tax-return.bin`)
  const links: Record<string, unknown> = {}
  for (const owner of [tag, `v-${tag}`])
    for (const [address, agent] of [
      ['', 'Firefox'],
      ['', 'Discordbot'],
      ['/raw', 'Firefox'],
    ])
      for (const name of ['tax-return', 'tax%20return'])
        links[
          `${owner === tag ? 'URL ID' : 'vanity ID'} ${name}${address} ${agent}`
        ] = [
          await open(`/${owner}/${name}.bin${address}`, agent),
          await open(
            `/${owner}/${name.replace('tax', 'fax')}.bin${address}`,
            agent
          ),
        ]
  result.links = links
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
