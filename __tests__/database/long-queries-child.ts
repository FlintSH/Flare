// Runs under Bun, outside Vitest, for direct-pool-runtime.test.ts: short
// queries while searches hold the other connections. Prints one
// `RESULT <json>` line.
import { closePgPool, viaDirectPool } from '@/lib/database/pg'
import { viaSpareConnection } from '@/lib/database/spare-connection'

const viaPool = () =>
  viaDirectPool(
    async () => true,
    async () => false
  )

const started = Date.now()
while (!(await viaPool()) && Date.now() - started < 8000) await Bun.sleep(25)

const result: Record<string, unknown> = { ready: await viaPool() }
let waiting = 3
const searches = Array.from({ length: waiting }, () =>
  viaSpareConnection(
    async (query) => query('SELECT pg_sleep(3)', []),
    async () => []
  ).finally(() => waiting--)
)
result.searchesStillRunning = await Promise.all(
  Array.from({ length: 6 }, () =>
    viaDirectPool(
      async (query) => (await query('SELECT 1', []), waiting),
      async () => null
    )
  )
)
await Promise.all(searches)
console.log(`RESULT ${JSON.stringify(result)}`)
await closePgPool()
process.exit(0)
