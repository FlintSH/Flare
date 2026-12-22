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
  recordFailure,
  recordFinish,
  recordRollback,
  recordStart,
  tableNames,
} from './history'
import {
  type Statement,
  endsTransaction,
  splitStatements,
  startsTransaction,
} from './statements'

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

/** A statement PostgreSQL refused, with where it stands in its script. */
export class ScriptError extends DatabaseError {
  override name = 'ScriptError'

  constructor(
    cause: DatabaseError,
    readonly statement: Statement
  ) {
    const { code, message } = cause
    super(code, /^[A-Z]+: /.test(message) ? message : `ERROR: ${message}`)
  }
}

const NO_LIMIT = 2 ** 31 - 1

/**
 * Runs a script the way PostgreSQL runs one it receives whole, which Prisma's
 * raw calls can't send: a single statement as it is, several in one
 * transaction, so all of them count or none does. A script that ends that
 * transaction itself goes on in a new one.
 *
 * With `?pgbouncer=true` Prisma puts a single statement in a transaction too,
 * where PostgreSQL refuses `CREATE INDEX CONCURRENTLY` and a few others.
 */
export async function runScript(
  client: PrismaClient,
  script: string
): Promise<void> {
  const statements = splitStatements(script)
  const run = async (db: Queryable, statement: Statement) => {
    try {
      await db.$executeRawUnsafe(statement.text)
    } catch (error) {
      throw new ScriptError(asDatabaseError(error), statement)
    }
  }

  if (statements.length === 0) return
  if (statements.length === 1 && !startsTransaction(statements[0]))
    return run(client, statements[0])

  await client.$transaction(
    async (tx) => {
      let opened: Statement | null = null
      for (const [index, statement] of statements.entries()) {
        await run(tx, statement)
        if (startsTransaction(statement)) opened = statement
        if (!endsTransaction(statement)) continue
        opened = null
        if (index < statements.length - 1) await tx.$executeRawUnsafe('BEGIN')
      }
      if (opened)
        throw new ScriptError(
          new DatabaseError(
            undefined,
            'The script starts a transaction here and never commits it, so nothing it did was kept.'
          ),
          opened
        )
      // Checks what is otherwise left for the commit, whose errors reach us
      // without PostgreSQL's own code and message.
      await tx
        .$executeRawUnsafe('SET CONSTRAINTS ALL IMMEDIATE')
        .catch((error: unknown) => {
          throw asDatabaseError(error)
        })
    },
    { maxWait: NO_LIMIT, timeout: NO_LIMIT }
  )
}

const EXCERPT_LINES = 12

/** The start of a statement with its line numbers, for an error message. */
function excerpt({ text, line }: Statement): string {
  const lines = text.split(/\r?\n/)
  const shown = lines
    .slice(0, EXCERPT_LINES)
    .map((content, index) => `${String(line + index).padStart(3)} ${content}`)
  if (lines.length > EXCERPT_LINES) shown.push('    ...')
  return shown.join('\n')
}

/** What PostgreSQL said, then the statement it said it about. */
export function describeScriptError({
  message,
  statement,
}: ScriptError): string {
  return `${message}\n\nStatement, from line ${statement.line}:\n${excerpt(statement)}`
}

async function applyMigration(
  client: PrismaClient,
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
${failure instanceof ScriptError ? describeScriptError(failure) : failure.message}`
    )
    // If the connection is gone, what the migration ran into matters more
    // than that the row couldn't be updated.
    await recordFailure(client, id, report.message).catch(() => {})
    throw report
  }
  await recordFinish(client, id)
}

/**
 * Applies the migrations the database doesn't have yet and returns their
 * names. `signal` stops it between two of them. Call it under the lock.
 */
export async function applyMigrations(
  client: PrismaClient,
  migrations: Migration[],
  {
    schema,
    signal,
    onApply,
  }: { schema: string; signal?: AbortSignal; onApply?: (name: string) => void }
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
    await createHistory(client)
  }

  const history = (await readHistory(client)) ?? []
  const failed = failedRows(history)
  if (failed.length > 0)
    throw new DatabaseError(
      'P3009',
      `migrate found failed migrations in the target database, new migrations will not be applied. Read more about how to resolve migration issues in a production database: ${RESOLVE_LINK}
${failed.map((row) => `The \`${row.name}\` migration started at ${row.startedAt} failed`).join('\n')}`
    )

  const applied: string[] = []
  for (const migration of pendingMigrations(migrations, history)) {
    signal?.throwIfAborted()
    onApply?.(migration.name)
    await applyMigration(client, migration)
    applied.push(migration.name)
  }
  return applied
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
    if (!history) await createHistory(tx)
    for (const row of failedRows(rows)) await recordRollback(tx, row.id)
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
  for (const row of failedRows(rows)) await recordRollback(client, row.id)
}
