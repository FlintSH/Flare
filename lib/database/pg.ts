import type { SQL } from 'bun'
import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'

import { loggers } from '@/lib/logger'

const logger = loggers.db

type BunSqlConstructor = typeof Bun.SQL
type BunSqlClient = InstanceType<BunSqlConstructor>
type BunSqlOptions = SQL.PostgresOrMySQLOptions

const DEFAULT_POOL_MAX = 4
const MAX_POOL_LIMIT = 100
const DEFAULT_IDLE_TIMEOUT_SECONDS = 30
const DEFAULT_CONNECTION_TIMEOUT_SECONDS = 10
/** How long requests skip the pool after it fails to connect. */
const PAUSE_MS = 30_000

/** Checks the connection and that the schema Prisma uses is the one it sees. */
const PROBE_SQL = 'SELECT 1 FROM "File" LIMIT 0'

/** How the pool uses TLS, read from `sslmode` the way Prisma reads it. */
type TlsMode = 'disable' | 'prefer' | 'require'

/** The direct pool's reading of a `DATABASE_URL`. */
export interface DirectPoolPlan {
  /** Settings of every connection, without `tls`. */
  options: BunSqlOptions
  /** `prefer` tries TLS first and uses plain text when the server has none. */
  tls: TlsMode
  /** `sslaccept=strict`: verify the server's certificate. */
  verify: boolean
  /** The certificate authority to verify against (`sslcert`). */
  caFile?: string
  /** Most connections the pool opens. */
  max: number
}

export type DirectPoolSetup =
  { ok: true; plan: DirectPoolPlan } | { ok: false; reason: string }

/** Runs one parameterized query on the direct pool. */
export type DirectQuery = <R = Record<string, unknown>>(
  text: string,
  values: unknown[]
) => Promise<R[]>

// Prisma ignores these, or they tune only its own pool, so the direct pool
// can leave them out and still connect the way Prisma does. Any other
// parameter, `socket_timeout` included, turns the pool off.
const IGNORED_PARAMS = new Set([
  'pool_timeout',
  'port',
  'sslpassword',
  'sslrootcert',
  'sslkey',
  'sslcrl',
])

function off(reason: string): DirectPoolSetup {
  return { ok: false, reason }
}

function parsePositiveInt(raw: string | null | undefined): number | null {
  const trimmed = raw?.trim()
  if (!trimmed || !/^\d+$/.test(trimmed)) return null
  const parsed = Number.parseInt(trimmed, 10)
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null
}

/**
 * `FLARE_PG_POOL_MAX` replaces the default. Otherwise the pool opens at most
 * 4 connections, and no more than Prisma's `connection_limit`.
 */
function poolSize(
  poolMax: string | undefined,
  connectionLimit: number | null
): number {
  const explicit = Number.parseInt(poolMax?.trim() ?? '', 10)
  if (Number.isFinite(explicit) && explicit >= 1)
    return Math.min(explicit, MAX_POOL_LIMIT)
  return Math.min(DEFAULT_POOL_MAX, connectionLimit ?? DEFAULT_POOL_MAX)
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

function decode(part: string): string | null {
  try {
    return decodeURIComponent(part)
  } catch {
    return null
  }
}

/**
 * Reads a Prisma `DATABASE_URL` for the direct `Bun.SQL` pool. Every setting
 * is passed to Bun explicitly, so neither the URL's parameters nor `PG*`
 * variables reach it as they are. A URL that asks for something the pool
 * can't do the way Prisma does turns the pool off, with the reason.
 */
export function planDirectPool(
  connectionString: string,
  poolMax?: string
): DirectPoolSetup {
  let url: URL
  try {
    url = new URL(connectionString)
  } catch {
    return off('DATABASE_URL is not a URL')
  }
  if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:')
    return off(`DATABASE_URL starts with ${url.protocol}`)

  const username = decode(url.username)
  const password = decode(url.password)
  const database = decode(url.pathname.split('/')[1] ?? '')
  if (!username || password === null || database === null)
    return off('DATABASE_URL has no user name, or one it cannot decode')

  // A host in brackets is an IPv6 address.
  const hostname = url.hostname.replace(/^\[(.*)\]$/, '$1')
  const port = url.port ? Number(url.port) : 5432
  const options: BunSqlOptions = {
    // An explicit URL keeps Bun from reading DATABASE_URL, parameters and
    // all. The fields below take priority over it and over PG* variables.
    url: `postgresql://${url.host || 'localhost'}/`,
    ...(hostname ? { hostname } : {}),
    port,
    username,
    password,
    // Prisma connects to `postgres` when the URL names no database.
    database: database || 'postgres',
    idleTimeout: DEFAULT_IDLE_TIMEOUT_SECONDS,
    connectionTimeout: DEFAULT_CONNECTION_TIMEOUT_SECONDS,
  }
  const startup: Record<string, string> = {}
  let tls: TlsMode = 'prefer'
  let verify = false
  let sslcert: string | undefined
  let connectionLimit: number | null = null

  // Prisma keeps the last value of a repeated parameter, as a Map does.
  for (const [name, value] of new Map(url.searchParams)) {
    switch (name) {
      case 'schema': {
        const quoted = formatQuotedSchema(value)
        if (quoted) startup.search_path = quoted
        break
      }
      case 'application_name':
      case 'options':
        startup[name] = value
        break
      case 'sslmode':
        // Prisma knows `disable` and `require` and reads any other value,
        // `verify-full` included, as `prefer`.
        tls = value === 'disable' || value === 'require' ? value : 'prefer'
        break
      case 'sslaccept':
        // Prisma verifies certificates only with `strict`.
        verify = value === 'strict'
        break
      case 'sslcert':
        // Prisma's sslcert is the certificate authority, not a client
        // certificate. It matters only with `sslaccept=strict`.
        sslcert = value
        break
      case 'sslidentity':
        return off('it cannot present a client certificate (sslidentity)')
      case 'channel_binding':
        // `prefer` and `disable` let a login go unbound; Bun can't bind one.
        if (value === 'require')
          return off('Bun cannot bind a login to TLS (channel_binding=require)')
        break
      case 'host':
        // Prisma reads a path as the directory of a unix socket.
        if (!value.startsWith('/'))
          return off('it reads the host parameter only as a socket directory')
        options.path = value
        break
      case 'connection_limit':
        connectionLimit = parsePositiveInt(value)
        break
      case 'connect_timeout': {
        const seconds = parsePositiveInt(value)
        if (seconds !== null) options.connectionTimeout = seconds
        break
      }
      case 'max_connection_lifetime': {
        const seconds = parsePositiveInt(value)
        if (seconds !== null) options.maxLifetime = seconds
        break
      }
      case 'max_idle_connection_lifetime': {
        const seconds = parsePositiveInt(value)
        if (seconds !== null) options.idleTimeout = seconds
        break
      }
      case 'pgbouncer': {
        const enabled = value.trim().toLowerCase()
        if (enabled === 'true' || enabled === '1') options.prepare = false
        break
      }
      case 'statement_cache_size':
        if (value.trim() === '0') options.prepare = false
        break
      default:
        if (!IGNORED_PARAMS.has(name))
          return off(`it does not read the DATABASE_URL parameter ${name}`)
    }
  }

  if (!hostname && !options.path) return off('DATABASE_URL names no host')
  if (verify && sslcert && !isAbsolute(sslcert))
    return off('it needs an absolute sslcert path')
  if (Object.keys(startup).length > 0) options.connection = startup

  return {
    ok: true,
    plan: {
      options,
      tls,
      verify,
      ...(verify && sslcert ? { caFile: sslcert } : {}),
      max: poolSize(poolMax, connectionLimit),
    },
  }
}

/**
 * Bun.SQL opens every connection of a pool at its first query. Each client
 * here holds one connection, and the pool adds a client only while all of
 * them are busy, up to `max`. A client closes its connection after
 * `idleTimeout` and opens it again for its next query.
 */
class DirectPool {
  private readonly clients: { sql: BunSqlClient; running: number }[]

  constructor(
    private readonly open: () => BunSqlClient,
    private readonly max: number,
    first: BunSqlClient
  ) {
    this.clients = [{ sql: first, running: 0 }]
  }

  async query<R>(text: string, values: unknown[]): Promise<R[]> {
    const client = this.pick()
    client.running++
    try {
      return Array.from(await client.sql.unsafe(text, values)) as R[]
    } finally {
      client.running--
    }
  }

  private pick() {
    let least = this.clients[0]
    for (const client of this.clients) {
      if (client.running === 0) return client
      if (client.running < least.running) least = client
    }
    if (this.clients.length >= this.max) return least
    const added = { sql: this.open(), running: 0 }
    this.clients.push(added)
    return added
  }

  async close() {
    await Promise.allSettled(
      this.clients.map(({ sql }) => sql.close({ timeout: 5 }))
    )
  }
}

interface PoolState {
  status: 'idle' | 'connecting' | 'ready' | 'off'
  pool?: DirectPool
  /** Requests use Prisma until then, after a connection failed. */
  pausedUntil: number
}

// Route handlers are bundled with their own copies of this module; the
// process keeps one pool.
const stateKey = Symbol.for('flare.database.pg')
const processState = globalThis as typeof globalThis & {
  [stateKey]?: PoolState
}

function poolState(): PoolState {
  return (processState[stateKey] ??= { status: 'idle', pausedUntil: 0 })
}

function getBunSqlConstructor(): BunSqlConstructor | null {
  const bunGlobal = (globalThis as { Bun?: { SQL?: BunSqlConstructor } }).Bun
  return typeof bunGlobal?.SQL === 'function' ? bunGlobal.SQL : null
}

function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : undefined
}

function describe(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  const code = errorCode(error)
  return code ? `${message} (${code})` : message
}

/** The server or the network may let a later attempt through. */
function retryable(error: unknown): boolean {
  const code = errorCode(error)
  if (code?.startsWith('ERR_POSTGRES_CONNECTION_')) return true
  const state = (error as { errno?: unknown } | null)?.errno
  // Too many connections, the server starting or shutting down, or tables
  // that migrations have yet to create.
  return (
    typeof state === 'string' &&
    (state.startsWith('53') || state.startsWith('57P') || state === '42P01')
  )
}

async function openPool(plan: DirectPoolPlan): Promise<DirectPool> {
  const SqlCtor = getBunSqlConstructor()!
  const ca = plan.caFile ? readFileSync(plan.caFile, 'utf8') : undefined
  const start = async (useTls: boolean) => {
    const options: BunSqlOptions = {
      ...plan.options,
      max: 1,
      tls: !useTls
        ? false
        : plan.verify
          ? { rejectUnauthorized: true, ...(ca ? { ca } : {}) }
          : { rejectUnauthorized: false },
    }
    const first = new SqlCtor(options)
    try {
      await first.unsafe(PROBE_SQL, [])
    } catch (error) {
      await first.close().catch(() => {})
      throw error
    }
    return new DirectPool(() => new SqlCtor(options), plan.max, first)
  }
  if (plan.tls === 'disable') return start(false)
  try {
    return await start(true)
  } catch (error) {
    // Bun's own `prefer` waits out the timeout when the server has no TLS.
    if (
      plan.tls === 'prefer' &&
      errorCode(error) === 'ERR_POSTGRES_TLS_NOT_AVAILABLE'
    )
      return start(false)
    throw error
  }
}

/** Connects in the background; requests use Prisma meanwhile. */
async function connect(state: PoolState): Promise<void> {
  state.status = 'connecting'
  const setup = planDirectPool(
    process.env.DATABASE_URL ?? '',
    process.env.FLARE_PG_POOL_MAX
  )
  if (!setup.ok) {
    state.status = 'off'
    logger.warn(
      `Direct PostgreSQL pool is off: ${setup.reason}. File delivery and short links use Prisma's pool instead.`
    )
    return
  }
  try {
    const pool = await openPool(setup.plan)
    // Shutdown closed the pool while it connected.
    if (state.status !== 'connecting') return void pool.close()
    state.pool = pool
    state.status = 'ready'
    state.pausedUntil = 0
    logger.info('Direct PostgreSQL pool connected', {
      maxConnections: setup.plan.max,
    })
  } catch (error) {
    if (state.status !== 'connecting') return
    if (!retryable(error)) {
      state.status = 'off'
      logger.warn(
        `Direct PostgreSQL pool is off: it could not connect: ${describe(error)}. File delivery and short links use Prisma's pool instead.`
      )
      return
    }
    state.status = 'idle'
    state.pausedUntil = Date.now() + PAUSE_MS
    logger.warn(
      `Direct PostgreSQL pool could not connect: ${describe(error)}. File delivery and short links use Prisma's pool and try again in 30 seconds.`
    )
  }
}

function readyPool(): DirectPool | null {
  if (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true')
    return null
  if (!getBunSqlConstructor() || !process.env.DATABASE_URL?.trim()) return null
  const state = poolState()
  const now = Date.now()
  if (state.status === 'ready' && now >= state.pausedUntil) return state.pool!
  if (state.status === 'idle' && now >= state.pausedUntil) void connect(state)
  return null
}

/**
 * Starts connecting at server start, so the first requests can use the pool
 * and the log names a DATABASE_URL it can't use right away.
 */
export function openDirectPool(): void {
  readyPool()
}

/**
 * Runs a hot query through the direct `Bun.SQL` pool when it is connected,
 * and through Prisma otherwise. A query that fails there runs again through
 * Prisma, so the pool never answers worse than Prisma alone. Off in test runs
 * (and outside Bun) so mocked Prisma unit tests stay authoritative.
 *
 * An ordinary query error rolls its statement back, so `fallback` can redo a
 * write. A lost connection can come after the write committed: a write passes
 * `afterLostConnection` to run instead, such as the same lookup without the
 * write.
 */
export async function viaDirectPool<T>(
  fast: (query: DirectQuery) => Promise<T>,
  fallback: () => Promise<T>,
  afterLostConnection: () => Promise<T> = fallback
): Promise<T> {
  const pool = readyPool()
  if (!pool) return fallback()
  try {
    return await fast((text, values) => pool.query(text, values))
  } catch (error) {
    // An ordinary query error leaves the connection usable. Anything else,
    // such as a refused or dropped connection, pauses the pool.
    if ((error as { severity?: unknown } | null)?.severity === 'ERROR') {
      logger.debug('Direct PostgreSQL query failed; Prisma runs it', {
        error: describe(error),
      })
    } else {
      poolState().pausedUntil = Date.now() + PAUSE_MS
      logger.warn(
        `Direct PostgreSQL pool failed: ${describe(error)}. File delivery and short links use Prisma's pool for 30 seconds.`
      )
      return afterLostConnection()
    }
    return fallback()
  }
}

/**
 * Cleanly closes the shared `Bun.SQL` connection pool during process shutdown.
 */
export async function closePgPool(): Promise<void> {
  const state = poolState()
  const pool = state.pool
  state.status = 'off'
  state.pool = undefined
  await pool?.close()
}
