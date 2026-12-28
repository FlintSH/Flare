import type { Prisma } from '@prisma/client'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'

import { quoteName } from './connection'

export interface Migration {
  name: string
  /** What its `migration.sql` says, or `null` when the file is missing. */
  script: string | null
}

export interface HistoryRow {
  id: string
  name: string
  startedAt: string
  finished: boolean
  rolledBack: boolean
}

/** Runs raw statements: the client itself, or one of its transactions. */
export type Queryable = Pick<
  Prisma.TransactionClient,
  '$executeRawUnsafe' | '$queryRawUnsafe'
>

/** The migrations in `folder`, oldest first; none when it doesn't exist. */
export async function readMigrations(folder: string): Promise<Migration[]> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    }
  )
  const names = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
  return Promise.all(
    names.map(async (name) => ({
      name,
      script: await readFile(
        path.join(folder, name, 'migration.sql'),
        'utf8'
      ).catch(() => null),
    }))
  )
}

/** The checksum Prisma records for a script. */
export function checksum(script: string): string {
  return createHash('sha256').update(script).digest('hex')
}

/** A row that neither finished nor was marked as rolled back blocks the next. */
export function failedRows(history: HistoryRow[]): HistoryRow[] {
  return history.filter((row) => !row.finished && !row.rolledBack)
}

/**
 * The migrations to apply, in order. As with Prisma, an applied one whose file
 * was edited since, or that this version of Flare doesn't have, changes
 * nothing, and one that was rolled back is applied again.
 */
export function pendingMigrations(
  migrations: Migration[],
  history: HistoryRow[]
): Migration[] {
  const recorded = new Set(
    history.filter((row) => !row.rolledBack).map((row) => row.name)
  )
  return migrations.filter(({ name }) => !recorded.has(name))
}

export interface HistoryStatus {
  /** Migrations the database has no row for, rolled back or not. */
  missing: string[]
  /** Migrations the database has a row for but the folder doesn't have. */
  unknown: string[]
  failed: string[]
  /** The last migration before the first missing one. */
  lastCommon: string | null
}

/** Compares the folder with the history the way `migrate status` does. */
export function historyStatus(
  migrations: Migration[],
  history: HistoryRow[]
): HistoryStatus {
  const recorded = new Set(history.map((row) => row.name))
  const local = new Set(migrations.map(({ name }) => name))
  const missing = migrations.filter(({ name }) => !recorded.has(name))
  const firstMissing = migrations.findIndex(({ name }) => !recorded.has(name))
  return {
    missing: missing.map(({ name }) => name),
    unknown: history.filter((row) => !local.has(row.name)).map((r) => r.name),
    failed: failedRows(history).map((row) => row.name),
    lastCommon: firstMissing > 0 ? migrations[firstMissing - 1].name : null,
  }
}

// The names stand alone, without the schema, in every statement below, as in
// Prisma's own: the connection's search_path decides where they are.

/** Prisma's history table, column for column. */
const CREATE_HISTORY = `CREATE TABLE _prisma_migrations (
    id                      VARCHAR(36) PRIMARY KEY NOT NULL,
    checksum                VARCHAR(64) NOT NULL,
    finished_at             TIMESTAMPTZ,
    migration_name          VARCHAR(255) NOT NULL,
    logs                    TEXT,
    rolled_back_at          TIMESTAMPTZ,
    started_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    applied_steps_count     INTEGER NOT NULL DEFAULT 0
)`

export async function createHistory(db: Queryable): Promise<void> {
  await db.$executeRawUnsafe(CREATE_HISTORY)
}

/** The rows in the order they started, or `null` when there is no table. */
export async function readHistory(db: Queryable): Promise<HistoryRow[] | null> {
  const [{ exists }] = await db.$queryRawUnsafe<{ exists: boolean }[]>(
    `SELECT to_regclass('_prisma_migrations') IS NOT NULL AS "exists"`
  )
  if (!exists) return null
  return db.$queryRawUnsafe<HistoryRow[]>(
    `SELECT id, migration_name AS name,
       to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US "UTC"') AS "startedAt",
       finished_at IS NOT NULL AS finished,
       rolled_back_at IS NOT NULL AS "rolledBack"
     FROM _prisma_migrations ORDER BY started_at`
  )
}

export async function tableNames(
  db: Queryable,
  schema: string
): Promise<string[]> {
  const rows = await db.$queryRawUnsafe<{ name: string }[]>(
    `SELECT tbl.relname::text AS name FROM pg_class AS tbl
     JOIN pg_namespace AS namespace ON namespace.oid = tbl.relnamespace
     WHERE tbl.relkind = 'r' AND namespace.nspname = $1`,
    schema
  )
  return rows.map(({ name }) => name)
}

export async function createSchemaIfMissing(
  db: Queryable,
  schema: string
): Promise<void> {
  const [{ exists }] = await db.$queryRawUnsafe<{ exists: boolean }[]>(
    `SELECT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = $1) AS "exists"`,
    schema
  )
  if (!exists)
    await db.$executeRawUnsafe(
      `CREATE SCHEMA IF NOT EXISTS ${quoteName(schema)}`
    )
}

/** Records that a migration starts and returns the row's id. */
export async function recordStart(
  db: Queryable,
  name: string,
  script: string
): Promise<string> {
  const id = randomUUID()
  await db.$executeRawUnsafe(
    `INSERT INTO _prisma_migrations (id, checksum, started_at, migration_name)
     VALUES ($1, $2, clock_timestamp(), $3)`,
    id,
    checksum(script),
    name
  )
  return id
}

export async function recordFinish(db: Queryable, id: string): Promise<void> {
  await db.$executeRawUnsafe(
    `UPDATE _prisma_migrations
     SET applied_steps_count = applied_steps_count + 1, finished_at = clock_timestamp()
     WHERE id = $1`,
    id
  )
}

export async function recordFailure(
  db: Queryable,
  id: string,
  logs: string
): Promise<void> {
  await db.$executeRawUnsafe(
    'UPDATE _prisma_migrations SET logs = $1 WHERE id = $2',
    logs,
    id
  )
}

/** Marks what `failedRows` finds for a migration as rolled back. */
export async function recordRollback(
  db: Queryable,
  name: string
): Promise<void> {
  await db.$executeRawUnsafe(
    `UPDATE _prisma_migrations SET rolled_back_at = clock_timestamp()
     WHERE migration_name = $1 AND finished_at IS NULL AND rolled_back_at IS NULL`,
    name
  )
}

/** Records a migration that somebody applied by hand. */
export async function recordApplied(
  db: Queryable,
  name: string,
  script: string
): Promise<void> {
  await db.$executeRawUnsafe(
    `INSERT INTO _prisma_migrations (id, checksum, logs, started_at, finished_at, migration_name)
     SELECT $1, $2, '', now, now, $3 FROM clock_timestamp() AS now`,
    randomUUID(),
    checksum(script),
    name
  )
}

/** Records a batch of migrations applied together on a fresh database, in order. */
export async function recordBatchApplied(
  db: Queryable,
  migrations: Array<{ name: string; script: string }>
): Promise<void> {
  if (migrations.length === 0) return
  const payload = JSON.stringify(
    migrations.map(({ name, script }) => ({
      id: randomUUID(),
      checksum: checksum(script),
      name,
    }))
  )
  await db.$executeRawUnsafe(
    `INSERT INTO _prisma_migrations (id, checksum, started_at, finished_at, migration_name, applied_steps_count)
     SELECT x.id, x.checksum, clock_timestamp(), clock_timestamp(), x.name, 1
     FROM jsonb_to_recordset($1::text::jsonb) AS x(id text, checksum text, name text)`,
    payload
  )
}
