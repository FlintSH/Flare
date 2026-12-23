import { PrismaClient } from '@prisma/client'

/** An error with its code: Prisma's (`P1001`) or PostgreSQL's (`42P01`). */
export class DatabaseError extends Error {
  override name = 'DatabaseError'

  constructor(
    readonly code: string | undefined,
    message: string
  ) {
    super(message)
  }
}

/** Reads what the Prisma client throws, whatever class it chose. */
export function asDatabaseError(error: unknown): DatabaseError {
  if (error instanceof DatabaseError) return error
  const { name, code, errorCode, message, meta, stack } = Object(error) as {
    name?: string
    code?: string
    errorCode?: string
    message?: string
    meta?: { code?: string; message?: string }
    stack?: string
  }
  // P2010 is any failure of a raw statement; PostgreSQL's answer is in `meta`.
  if (code === 'P2010' && meta?.message)
    return new DatabaseError(meta.code, meta.message)
  if (name?.startsWith('PrismaClient'))
    return new DatabaseError(code ?? errorCode, message ?? name)
  // A TypeError and the like is a mistake in Flare, and the stack says where.
  const text = name === 'Error' ? message : stack
  return new DatabaseError(undefined, text ?? String(error))
}

/**
 * The parameters migrations add to `DATABASE_URL`. Prisma keeps the last value
 * of a repeated parameter, so these win over the ones already there.
 */
const MIGRATION_PARAMS = {
  // The advisory lock and what a migration sets with SET belong to one
  // connection, so there is only one and it stays open.
  connection_limit: '1',
  single_use_connections: 'false',
  max_connection_lifetime: '0',
  max_idle_connection_lifetime: '0',
  // A migration may take as long as it needs.
  pool_timeout: '0',
  socket_timeout: '0',
  // A migration changes what a prepared statement was prepared for.
  statement_cache_size: '0',
}

export function migrationUrl(databaseUrl: string): string {
  // A space or line break at the end is no part of a URL, until something
  // follows it.
  const [url, ...fragment] = databaseUrl.replace(/[\0-\x20]+$/, '').split('#')
  const given = new URLSearchParams(url.slice(url.indexOf('?') + 1))
  const params = new URLSearchParams(MIGRATION_PARAMS)
  for (const name of Object.keys(MIGRATION_PARAMS)) {
    // Prisma refuses a value it can't read. The server would only find out
    // after the migrations if ours took its place.
    const value = given.getAll(name).at(-1)
    if (value !== undefined && !/^(\d+|true|false)$/.test(value))
      params.delete(name)
  }
  return [`${url}${url.includes('?') ? '&' : '?'}${params}`, ...fragment].join(
    '#'
  )
}

/** Opens the connection, or throws the reason it can't as `DatabaseError`. */
export async function connect(databaseUrl: string): Promise<PrismaClient> {
  let client: PrismaClient | undefined
  try {
    client = new PrismaClient({
      datasourceUrl: migrationUrl(databaseUrl),
      errorFormat: 'minimal',
    })
    await client.$connect()
    return client
  } catch (error) {
    await client?.$disconnect().catch(() => {})
    throw asDatabaseError(error)
  }
}

/** The parts of `DATABASE_URL` as Prisma reads them. */
function readUrl(databaseUrl: string) {
  const url = new URL(databaseUrl)
  const param = (name: string) => url.searchParams.getAll(name).at(-1)
  const host = param('host')
  return {
    url,
    // Prisma takes the name as it stands in the URL, without decoding it.
    database: url.pathname.split('/')[1] || 'postgres',
    schema: param('schema') ?? 'public',
    location: host?.startsWith('/') ? `unix:${host}` : (host ?? url.host),
  }
}

export function schemaOf(databaseUrl: string): string {
  return readUrl(databaseUrl).schema
}

/** Names the database for a log, without the user or the password. */
export function describeDatabase(databaseUrl: string): string {
  const { database, schema, location } = readUrl(databaseUrl)
  return `PostgreSQL database "${database}", schema "${schema}" at "${location}"`
}

export function quoteName(name: string): string {
  return `"${name.replaceAll('"', '""')}"`
}

/**
 * Databases to connect to for `CREATE DATABASE`: the usual one, the one every
 * server has, and the only one DigitalOcean's managed PostgreSQL offers.
 */
const MAINTENANCE_DATABASES = ['postgres', 'template1', 'defaultdb']

/** Creates the database `DATABASE_URL` names. */
export async function createDatabase(databaseUrl: string): Promise<void> {
  const { url, database } = readUrl(databaseUrl)
  url.searchParams.delete('schema')
  // With pgbouncer=true Prisma puts every statement in a transaction, where
  // PostgreSQL refuses CREATE DATABASE.
  url.searchParams.delete('pgbouncer')

  for (const maintenance of MAINTENANCE_DATABASES) {
    url.pathname = `/${maintenance}`
    let client: PrismaClient
    try {
      client = await connect(url.href)
    } catch (error) {
      // It doesn't exist (P1003), or this user may not connect to it (P1010).
      if (['P1003', 'P1010'].includes((error as DatabaseError).code ?? ''))
        continue
      throw error
    }
    try {
      await client.$executeRawUnsafe(`CREATE DATABASE ${quoteName(database)}`)
    } catch (error) {
      const failure = asDatabaseError(error)
      // Another container that starts at the same moment created it first.
      if (failure.code !== '42P04' && failure.code !== '23505') throw failure
    } finally {
      await client.$disconnect()
    }
    return
  }
  throw new DatabaseError(
    'P3000',
    `Failed to create database: could not connect to a default database (${MAINTENANCE_DATABASES.join(', ')}) to create "${database}" from.`
  )
}
