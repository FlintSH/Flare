// Runs under Bun, outside Vitest, for direct-pool-runtime.test.ts: a list or
// search that PostgreSQL cancels. Prints one `RESULT <json>` line.
import { closePgPool, viaDirectPool } from '@/lib/database/pg'
import { viaSpareConnection } from '@/lib/database/spare-connection'

const viaPool = () =>
  viaDirectPool(
    async () => true,
    async () => false
  )

const started = Date.now()
while (!(await viaPool()) && Date.now() - started < 8000) await Bun.sleep(25)

const result = {
  ready: await viaPool(),
  answer: await viaSpareConnection(
    async (query) => (await query('SELECT pg_sleep(10)', []), 'finished'),
    async () => 'ran again'
  ).catch((error) => error.errno),
  poolAfterwards: await viaPool(),
}
console.log(`RESULT ${JSON.stringify(result)}`)
await closePgPool()
process.exit(0)
