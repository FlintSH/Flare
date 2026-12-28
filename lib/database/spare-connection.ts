import { type DirectQuery, planDirectPool, viaDirectPool } from './pg'

const directPool = planDirectPool(
  process.env.DATABASE_URL ?? '',
  process.env.FLARE_PG_POOL_MAX
)
const LONG_QUERIES = directPool.ok ? Math.max(0, directPool.plan.max - 1) : 0
let running = 0

/**
 * `viaDirectPool` for lists and searches, which can take long in a large
 * library. Together they never take the last connection, so files, short
 * links and sign-ins don't wait for one: `fallback` runs instead.
 */
export async function viaSpareConnection<T>(
  fast: (query: DirectQuery) => Promise<T>,
  fallback: () => Promise<T>
): Promise<T> {
  if (running >= LONG_QUERIES) return fallback()
  running++
  // PostgreSQL cancels one at a statement timeout. Again it would only take as
  // long.
  let cancelled: { errno?: unknown } | undefined
  try {
    return await viaDirectPool(
      (query) =>
        fast((text, values) => query(text, values, 'long')).catch((error) => {
          if (error?.errno === '57014') cancelled = error
          throw error
        }),
      async () => {
        if (cancelled) throw cancelled
        return fallback()
      }
    )
  } finally {
    running--
  }
}
