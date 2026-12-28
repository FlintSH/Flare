import type { PrismaClient } from '@prisma/client'
import { setTimeout as sleep } from 'node:timers/promises'

import { DatabaseError, asDatabaseError } from './connection'
import {
  type Migration,
  type Queryable,
  createHistory,
  createSchemaIfMissing,
  failedRows,
  pendingMigrations,
  readHistory,
  recordApplied,
  recordBatchApplied,
  recordFailure,
  recordFinish,
  recordRollback,
  recordStart,
  tableNames,
} from './history'

// The runner does what `prisma migrate deploy` 6.19 does for Flare's
// migrations, on Prisma's own history table and under Prisma's own lock, so the
// two can take turns on a database, or meet on it when an old and a new
// container start together.

const RESOLVE_LINK = 'https://pris.ly/d/migrate-resolve'
const BASELINE_LINK = 'https://pris.ly/d/migrate-baseline'

/** The advisory lock Prisma holds while it migrates. */
const LOCK_ID = 72707369
const LOCK_WAIT_MS = 10_000
const LOCK_RETRY_MS = 200

/** Prisma ends a transaction after 5 seconds by default. */
const ONE_DAY_MS = 24 * 60 * 60 * 1000

/** Prisma's own switch, for poolers that can't keep a session's lock. */
function lockDisabled(): boolean {
  const value = process.env.PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK
  return value !== undefined && value !== '' && value !== '0'
}

interface LockOptions {
  signal?: AbortSignal
  /** Called once if somebody else holds the lock. */
  onWait?: () => void
  waitMs?: number
}

/** Runs `task` while no one else migrates this database. */
export async function withMigrationLock<T>(
  client: PrismaClient,
  task: () => Promise<T>,
  { signal, onWait, waitMs = LOCK_WAIT_MS }: LockOptions = {}
): Promise<T> {
  if (lockDisabled()) return task()

  const tryLock = async () => {
    const [{ locked }] = await client.$queryRawUnsafe<{ locked: boolean }[]>(
      `SELECT pg_try_advisory_lock(${LOCK_ID}) AS locked`
    )
    return locked
  }
  if (!(await tryLock())) {
    onWait?.()
    const deadline = Date.now() + waitMs
    do {
      if (Date.now() >= deadline)
        throw new DatabaseError(
          'P1002',
          `Another container or command has been migrating this database for more than ${waitMs / 1000} seconds (advisory lock ${LOCK_ID}). Start again once it is done.`
        )
      await sleep(LOCK_RETRY_MS, undefined, { signal })
    } while (!(await tryLock()))
  }

  try {
    return await task()
  } finally {
    // Closing the connection frees the lock too, but a pooler keeps it open.
    await client
      .$executeRawUnsafe(`SELECT pg_advisory_unlock(${LOCK_ID})`)
      .catch(() => {})
  }
}

/** A string for PostgreSQL, whatever is in the text. */
const quote = (text: string) => `E'${text.replace(/['\\]/g, '$&$&')}'`

/**
 * Runs a script so that all of it counts or none does. It goes inside one `DO`,
 * because PostgreSQL refuses several statements in one of Prisma's raw calls,
 * and `DO` takes no `BEGIN` or `COMMIT` from the script. A statement that can't
 * run inside another (25001), such as `CREATE INDEX CONCURRENTLY`, or that
 * commits by itself (2D000), goes as it is and has to be alone.
 */
export async function runScript(
  client: Queryable,
  script: string
): Promise<void> {
  try {
    await client.$executeRawUnsafe(
      `DO ${quote(`BEGIN EXECUTE ${quote(script)}; END`)}`
    )
  } catch (error) {
    const { code } = asDatabaseError(error)
    if (code !== '25001' && code !== '2D000') throw error
    await client.$executeRawUnsafe(script)
  }
}

async function applyMigration(
  client: Queryable,
  { name, script }: Migration
): Promise<void> {
  if (script === null)
    throw new DatabaseError(
      'P3015',
      `Could not find the migration file at prisma/migrations/${name}/migration.sql. Please delete the directory or restore the migration file.`
    )

  const id = await recordStart(client, name, script)
  try {
    await runScript(client, script)
  } catch (error) {
    const failure = asDatabaseError(error)
    const report = new DatabaseError(
      'P3018',
      `A migration failed to apply. New migrations cannot be applied before the error is recovered from. Read more about how to resolve migration issues in a production database: ${RESOLVE_LINK}

Migration name: ${name}

Database error code: ${failure.code ?? 'none'}

Database error:
${failure.message}`
    )
    // If the connection is gone, what the migration ran into matters more
    // than that the row couldn't be updated.
    await recordFailure(client, id, report.message).catch(() => {})
    throw report
  }
  await recordFinish(client, id)
}

interface ApplyOptions {
  signal?: AbortSignal
  onApply?: (name: string) => void
}

async function applyEach(
  client: Queryable,
  migrations: Migration[],
  { signal, onApply }: ApplyOptions
): Promise<string[]> {
  for (const migration of migrations) {
    signal?.throwIfAborted()
    onApply?.(migration.name)
    await applyMigration(client, migration)
  }
  return migrations.map(({ name }) => name)
}

/**
 * Applies the migrations the database doesn't have yet and returns their
 * names. `signal` stops it between two of them. Call it under the lock.
 */
export async function applyMigrations(
  client: PrismaClient,
  migrations: Migration[],
  { schema, ...options }: ApplyOptions & { schema: string }
): Promise<string[]> {
  await createSchemaIfMissing(client, schema)

  const tables = await tableNames(client, schema)
  if (!tables.includes('_prisma_migrations')) {
    // PostGIS brings tables of its own.
    const postgis =
      /^(spatial_ref_sys|geometry_columns|geography_columns|raster_columns|raster_overviews)$/i
    if (tables.some((table) => !postgis.test(table)))
      throw new DatabaseError(
        'P3005',
        `The database schema is not empty. Read more about how to baseline an existing production database: ${BASELINE_LINK}`
      )
    // In one transaction PostgreSQL writes an empty database to disk once
    // instead of after every step. If that fails, nothing of it stays, and the
    // ordinary way below applies what it can and records what fails.
    try {
      return await client.$transaction(
        async (tx) => {
          await createHistory(tx)
          if (
            migrations.length > 1 &&
            migrations.every(
              (m): m is { name: string; script: string } => m.script !== null
            )
          ) {
            for (const migration of migrations) {
              options.signal?.throwIfAborted()
              options.onApply?.(migration.name)
            }
            options.signal?.throwIfAborted()
            const body = migrations
              .map((m) => `EXECUTE ${quote(m.script)};`)
              .join(' ')
            await tx.$executeRawUnsafe(`DO ${quote(`BEGIN ${body} END`)}`)
            await recordBatchApplied(tx, migrations)
            return migrations.map(({ name }) => name)
          }
          return applyEach(tx, migrations, options)
        },
        { timeout: ONE_DAY_MS }
      )
    } catch {
      options.signal?.throwIfAborted()
    }
    if (!(await readHistory(client))) await createHistory(client)
  }

  const history = (await readHistory(client)) ?? []
  const failed = failedRows(history)
  if (failed.length > 0)
    throw new DatabaseError(
      'P3009',
      `migrate found failed migrations in the target database, new migrations will not be applied. Read more about how to resolve migration issues in a production database: ${RESOLVE_LINK}
${failed.map((row) => `The \`${row.name}\` migration started at ${row.startedAt} failed`).join('\n')}`
    )

  return applyEach(client, pendingMigrations(migrations, history), options)
}

/** Records that a migration was applied by hand. Call it under the lock. */
export async function markApplied(
  client: PrismaClient,
  migrations: Migration[],
  name: string
): Promise<void> {
  const script = migrations.find((migration) => migration.name === name)?.script
  if (script === undefined || script === null)
    throw new DatabaseError(
      'P3017',
      `The migration ${name} could not be found. Please make sure that the migration exists, and that you included the whole name of the directory. (example: "20201207184859_initial_migration")`
    )

  const history = await readHistory(client)
  const rows = (history ?? []).filter((row) => row.name === name)
  if (rows.some((row) => row.finished))
    throw new DatabaseError(
      'P3008',
      `The migration \`${name}\` is already recorded as applied in the database.`
    )
  await client.$transaction(async (tx) => {
    if (history) await recordRollback(tx, name)
    else await createHistory(tx)
    await recordApplied(tx, name, script)
  })
}

/** Records that a failed migration was undone by hand. Needs the lock too. */
export async function markRolledBack(
  client: PrismaClient,
  name: string
): Promise<void> {
  const history = await readHistory(client)
  if (!history)
    throw new DatabaseError(
      undefined,
      'This database has no migration history, so there is nothing to mark as rolled back.'
    )
  const rows = history.filter((row) => row.name === name)
  if (rows.length === 0)
    throw new DatabaseError(
      'P3011',
      `Migration \`${name}\` cannot be rolled back because it was never applied to the database. Hint: did you pass in the whole migration name? (example: "20201207184859_initial_migration")`
    )
  if (rows.every((row) => row.finished))
    throw new DatabaseError(
      'P3012',
      `Migration \`${name}\` cannot be rolled back because it is not in a failed state.`
    )
  await recordRollback(client, name)
}
