const poolKey = Symbol.for('flare.database.pg')

type BunSqlClient = InstanceType<typeof Bun.SQL>
type BunSqlConstructor = typeof Bun.SQL

const processState = globalThis as typeof globalThis & {
  [poolKey]?: BunSqlClient
}

const DEFAULT_POOL_MAX = 10
const MAX_POOL_LIMIT = 100
const DEFAULT_IDLE_TIMEOUT_SECONDS = 30
const DEFAULT_CONNECTION_TIMEOUT_SECONDS = 10

// Prisma-specific connection URI query parameters that PostgreSQL rejects as
// unrecognized GUC startup parameters when passed through to Bun.SQL.
const PRISMA_ONLY_QUERY_PARAMS = [
  'schema',
  'connection_limit',
  'pool_timeout',
  'pgbouncer',
  'statement_cache_size',
  'connect_timeout',
  'socket_timeout',
  'sslaccept',
] as const

export interface BunSqlConfig {
  url: string
  max: number
  idleTimeout: number
  connectionTimeout: number
  prepare?: boolean
  connection?: Record<string, string>
}

export interface PgQueryResult<T> {
  rows: T[]
}

function getBunSqlConstructor(): BunSqlConstructor | null {
  const bunGlobal = (globalThis as { Bun?: { SQL?: BunSqlConstructor } }).Bun
  return typeof bunGlobal?.SQL === 'function' ? bunGlobal.SQL : null
}

function parsePoolMax(raw: string | undefined): number {
  if (!raw) return DEFAULT_POOL_MAX
  const parsed = Number.parseInt(raw.trim(), 10)
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_POOL_MAX
  return Math.min(parsed, MAX_POOL_LIMIT)
}

function parsePositiveInt(raw: string | null): number | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const parsed = Number.parseInt(trimmed, 10)
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null
}

/**
 * Safely double-quotes a PostgreSQL identifier for use in `search_path`,
 * escaping embedded double quotes as `""` and rejecting empty/NUL inputs.
 */
function formatQuotedSchema(schema: string): string | null {
  const trimmed = schema.trim()
  if (!trimmed || trimmed.includes('\0')) return null
  return `"${trimmed.replace(/"/g, '""')}"`
}

/**
 * Translates a Prisma-compatible PostgreSQL `DATABASE_URL` into a `Bun.SQL`
 * configuration object: strips Prisma-only query parameters, maps `?schema=`
 * to `connection.search_path`, maps `?pgbouncer=true` to `prepare: false`, and
 * maps `?connect_timeout=<sec>` to `connectionTimeout`.
 */
export function buildBunSqlConfig(
  connectionString: string,
  max: number
): BunSqlConfig {
  const config: BunSqlConfig = {
    url: connectionString,
    max,
    idleTimeout: DEFAULT_IDLE_TIMEOUT_SECONDS,
    connectionTimeout: DEFAULT_CONNECTION_TIMEOUT_SECONDS,
  }

  try {
    const url = new URL(connectionString)

    const schema = url.searchParams.get('schema')
    if (schema) {
      const quotedSchema = formatQuotedSchema(schema)
      if (quotedSchema) {
        config.connection = { search_path: quotedSchema }
      }
    }

    const pgbouncer = url.searchParams.get('pgbouncer')?.trim().toLowerCase()
    if (pgbouncer === 'true' || pgbouncer === '1') {
      config.prepare = false
    }

    const connectTimeout = parsePositiveInt(
      url.searchParams.get('connect_timeout')
    )
    if (connectTimeout !== null) {
      config.connectionTimeout = connectTimeout
    }

    for (const param of PRISMA_ONLY_QUERY_PARAMS) {
      url.searchParams.delete(param)
    }

    config.url = url.toString()
  } catch {
    // Non-URL connection strings pass through unchanged.
  }

  return config
}

/**
 * Whether hot read paths may bypass Prisma's query engine and query PostgreSQL
 * directly through the shared `Bun.SQL` pool. Disabled automatically in test
 * runs (and when running outside Bun) so mocked Prisma unit tests remain
 * authoritative.
 */
export function shouldUsePgFastPath(): boolean {
  if (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true') {
    return false
  }
  return (
    getBunSqlConstructor() !== null && Boolean(process.env.DATABASE_URL?.trim())
  )
}

function getSqlClient(): BunSqlClient | null {
  const connectionString = process.env.DATABASE_URL?.trim()
  if (!connectionString) return null

  const SqlCtor = getBunSqlConstructor()
  if (!SqlCtor) return null

  let client = processState[poolKey]
  if (!client) {
    client = new SqlCtor(
      buildBunSqlConfig(
        connectionString,
        parsePoolMax(process.env.FLARE_PG_POOL_MAX)
      )
    )
    processState[poolKey] = client
  }

  return client
}

/**
 * Executes a parameterized SQL query against the shared `Bun.SQL` pool.
 */
export async function pgQuery<T = Record<string, unknown>>(
  text: string,
  values?: unknown[]
): Promise<PgQueryResult<T>> {
  const sql = getSqlClient()
  if (!sql) {
    throw new Error(
      'DATABASE_URL or Bun.SQL is not configured for direct SQL queries'
    )
  }
  const rows = await sql.unsafe(text, values ?? [])
  return { rows: Array.from(rows) as T[] }
}

/**
 * Cleanly closes the shared `Bun.SQL` connection pool during process shutdown.
 */
export async function closePgPool(): Promise<void> {
  const sql = processState[poolKey]
  if (!sql) return
  delete processState[poolKey]
  await sql.close({ timeout: 5 })
}
