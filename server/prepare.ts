import type { PrismaClient } from '@prisma/client'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import {
  announceWait,
  connectOrCreate,
  databaseUrl,
  deploy,
  printError,
  runPrismaCommand,
} from '@/lib/database/migrations/commands'
import {
  DatabaseError,
  asDatabaseError,
  connect,
  describeDatabase,
} from '@/lib/database/migrations/connection'
import { readMigrations } from '@/lib/database/migrations/history'
import { withMigrationLock } from '@/lib/database/migrations/runner'
import { migrateConfig } from '@/lib/startup/default-config'
import { hashFilePasswords } from '@/lib/startup/file-passwords'

// Readies the database for the server, which scripts/start.sh starts next:
// waits for PostgreSQL, applies the migrations, stores the default settings
// and hashes file passwords left from the first releases. The image has no
// Prisma CLI, so docker/prisma.js brings its commands here too, as do the two
// scripts that run one step each.

// For a database that has to recover first. The image's health check leaves
// time for it.
const WAIT_MINUTES = 2
const RETRY_MS = 2000

/** The status a stop during start-up ends with, as a shell reports it. */
const STOP_STATUS = { SIGTERM: 143, SIGINT: 130 } as const

/** The folder that holds Flare's `prisma/`, wherever this was started from. */
function projectRoot(): string {
  // One folder up from the source, two from the bundle in dist/server. The
  // nearer one counts: a checkout can lie in another project with a prisma/.
  const near = path.resolve(import.meta.dirname, '..')
  return existsSync(path.join(near, 'prisma', 'migrations'))
    ? near
    : path.resolve(near, '..')
}

/**
 * Connects, trying again while PostgreSQL starts. Returns `null` when it
 * answers but doesn't have the database yet.
 */
async function waitForDatabase(
  url: string,
  signal: AbortSignal
): Promise<PrismaClient | null> {
  // A stop shouldn't have to wait for a server that doesn't answer.
  const stopped = new Promise<never>((_, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason))
  )
  stopped.catch(() => {})

  const deadline = Date.now() + WAIT_MINUTES * 60_000
  for (;;) {
    try {
      signal.throwIfAborted()
      return await Promise.race([connect(url), stopped])
    } catch (error) {
      signal.throwIfAborted()
      const { code, message } = asDatabaseError(error)
      if (code === 'P1003') return null
      // DATABASE_URL itself is wrong, which trying again won't change.
      if (code === 'P1012' || code === 'P1013') throw error
      if (Date.now() >= deadline)
        throw new DatabaseError(
          code,
          `${message}\n\nCould not connect to the database for ${WAIT_MINUTES} minutes`
        )
    }
    console.log('Database not ready yet. Retrying in 2 seconds...')
    await sleep(RETRY_MS, undefined, { signal })
  }
}

/** Runs every step; an error is printed with the step that failed. */
async function prepare(signal: AbortSignal): Promise<boolean> {
  let failure = 'Failed to initialize database'
  let client: PrismaClient | null = null
  try {
    const url = databaseUrl()
    console.log('Waiting for database to be ready...')
    client = await waitForDatabase(url, signal)
    console.log('Database is ready!')

    failure = 'Failed to run migrations'
    console.log('Running database migrations...')
    const db = (client ??= await connectOrCreate(url))
    console.log(describeDatabase(url))
    const folder = path.join(projectRoot(), 'prisma', 'migrations')
    const migrations = await readMigrations(folder)
    if (migrations.length === 0)
      throw new Error(`There are no migrations in ${folder}`)

    await withMigrationLock(db, () => deploy(db, url, migrations, signal), {
      signal,
      onWait: announceWait,
    })

    failure = 'Failed to run config migrations'
    console.log('Running config migrations...')
    await migrateConfig(db)

    failure = 'Failed to run password migrations'
    console.log('Running password migrations...')
    await hashFilePasswords(db, signal)
    return true
  } catch (error) {
    // A stop is no failure; whoever asked for it knows.
    if (!signal.aborted || (error as Error).name !== 'AbortError') {
      printError(error)
      console.error(failure)
    }
    return false
  } finally {
    await client?.$disconnect()
  }
}

/** Runs one step on its own, for scripts/migrate-config.js and its sibling. */
async function runStep(
  step: (client: PrismaClient) => Promise<void>,
  failure: string
): Promise<number> {
  let client: PrismaClient | undefined
  try {
    client = await connect(databaseUrl())
    await step(client)
    return 0
  } catch (error) {
    printError(error)
    console.error(failure)
    return 1
  } finally {
    await client?.$disconnect()
  }
}

async function main([command, ...args]: string[]): Promise<number> {
  switch (command) {
    case 'prisma':
      return runPrismaCommand(args, projectRoot())
    case 'config':
      return runStep(migrateConfig, 'Failed to migrate config')
    case 'passwords':
      return runStep(hashFilePasswords, 'Failed to migrate file passwords')
    case undefined:
      break
    default:
      console.error(`Unknown command: ${command}`)
      return 1
  }

  const stop = new AbortController()
  let stopStatus: number | undefined
  for (const [name, status] of Object.entries(STOP_STATUS))
    process.on(name, () => {
      if (stopStatus !== undefined) return
      stopStatus = status
      console.log('Stopping before Flare starts')
      stop.abort()
    })
  const ready = await prepare(stop.signal)
  return stopStatus ?? (ready ? 0 : 1)
}

process.exit(await main(process.argv.slice(2)))
