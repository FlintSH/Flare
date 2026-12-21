import {
  Pool,
  type PoolConfig,
  type QueryResult,
  type QueryResultRow,
} from 'pg'

import { loggers } from '@/lib/logger'

const poolKey = Symbol.for('flare.database.pg')

const processState = globalThis as typeof globalThis & {
  [poolKey]?: Pool
}

const DEFAULT_POOL_MAX = 10
const MAX_POOL_LIMIT = 100

function parsePoolMax(raw: string | undefined): number {
  if (!raw) return DEFAULT_POOL_MAX
  const parsed = Number.parseInt(raw.trim(), 10)
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_POOL_MAX
  return Math.min(parsed, MAX_POOL_LIMIT)
}

/**
 * Formats a PostgreSQL startup `options` value for `search_path` matching
 * Prisma's `?schema=<name>` connection parameter. Quotes the identifier safely
 * and escapes whitespace/backslashes for libpq option parsing.
 */
function formatSearchPathOption(schema: string): string | null {
  const trimmed = schema.trim()
  if (!trimmed || trimmed.includes('\0')) return null
  const quotedIdent = `"${trimmed.replace(/"/g, '""')}"`
  const escaped = quotedIdent.replace(/([\\\s])/g, '\\$1')
  return `-c search_path=${escaped}`
}

/**
 * Extracts `?schema=<name>` from a PostgreSQL connection URI and builds a
 * `PoolConfig` whose connections use that schema as their `search_path`,
 * keeping direct `pg` reads aligned with Prisma on custom schemas.
 */
export function buildPgPoolConfig(
  connectionString: string,
  max: number
): PoolConfig {
  const config: PoolConfig = {
    connectionString,
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  }

  try {
    const url = new URL(connectionString)
    const schema = url.searchParams.get('schema')
    if (schema) {
      const searchPathOption = formatSearchPathOption(schema)
      if (searchPathOption) {
        const existingOptions = url.searchParams.get('options')?.trim()
        config.options = existingOptions
          ? `${existingOptions} ${searchPathOption}`
          : searchPathOption
      }
    }
  } catch {
    // Non-URL libpq connection strings pass through unchanged.
  }

  return config
}

/**
 * Whether hot read paths may bypass Prisma's query engine and query PostgreSQL
 * directly through the shared `pg` pool. Disabled automatically in test runs so
 * mocked Prisma unit tests remain authoritative.
 */
export function shouldUsePgFastPath(): boolean {
  if (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true') {
    return false
  }
  return Boolean(process.env.DATABASE_URL?.trim())
}

/**
 * Returns the process-wide `pg` connection pool, lazily created from
 * `DATABASE_URL` and bounded by `FLARE_PG_POOL_MAX` (default 10).
 */
export function getPgPool(): Pool | null {
  const connectionString = process.env.DATABASE_URL?.trim()
  if (!connectionString) return null

  let pool = processState[poolKey]
  if (!pool) {
    pool = new Pool(
      buildPgPoolConfig(
        connectionString,
        parsePoolMax(process.env.FLARE_PG_POOL_MAX)
      )
    )
    pool.on('error', (error) => {
      loggers.db.error('Idle pg pool client error', error)
    })
    processState[poolKey] = pool
  }

  return pool
}

/**
 * Executes a parameterized SQL query against the shared `pg` pool.
 */
export async function pgQuery<T extends QueryResultRow = QueryResultRow>(
  text: string,
  values?: unknown[]
): Promise<QueryResult<T>> {
  const pool = getPgPool()
  if (!pool) {
    throw new Error('DATABASE_URL is not configured for direct pg queries')
  }
  return pool.query<T>(text, values)
}

/**
 * Cleanly closes the shared `pg` connection pool during process shutdown.
 */
export async function closePgPool(): Promise<void> {
  const pool = processState[poolKey]
  if (!pool) return
  delete processState[poolKey]
  await pool.end()
}
