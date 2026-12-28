// Runs under Bun, outside Vitest, with the direct pool on: the `statements`
// case of direct-pool-runtime.test.ts, against a disposable database. Prints
// one `RESULT <json>` line.
import { closePgPool, viaDirectPool } from '@/lib/database/pg'

const ask = (text: string, values: unknown[] = []) =>
  viaDirectPool(
    async (query) => (await query<{ n: number }>(text, values))[0].n,
    async () => -1
  )
const count = (from: string) => ask(`SELECT count(*)::int AS n FROM ${from}`)
/** As long as the statement of a file list, and different for each `n`. */
const padding = 'x'.repeat(5_000)
const different = (n: number) =>
  ask(`SELECT $1::int AS n /* ${n} ${padding} */`, [n])

for (let i = 0; i < 300 && (await ask('SELECT 1 AS n')) !== 1; i++)
  await Bun.sleep(25)

// All sent at once: their connection is replaced while they still wait.
const waiting = await Promise.all([
  ask('SELECT $1::int AS n FROM pg_sleep(0.3)', [0]),
  ...Array.from({ length: 150 }, (_, i) => different(i + 1)),
])
let wrong = waiting.filter((n, i) => n !== i).length
let most = 0
for (let i = 151; i < 400; i++) {
  if ((await different(i)) !== i) wrong++
  most = Math.max(most, await count('pg_prepared_statements'))
}
await Bun.sleep(200)
const connections = await count(
  `pg_stat_activity WHERE application_name = 'flare-direct-pool-statements'`
)
await closePgPool()

console.log(`RESULT ${JSON.stringify({ wrong, most, connections })}`)
process.exit(0)
