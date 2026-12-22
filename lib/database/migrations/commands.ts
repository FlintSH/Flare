import type { PrismaClient } from '@prisma/client'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { text } from 'node:stream/consumers'
import { type ParseArgsOptionsConfig, parseArgs } from 'node:util'

import {
  DatabaseError,
  asDatabaseError,
  connect,
  createDatabase,
  describeDatabase,
  schemaOf,
} from './connection'
import {
  type HistoryRow,
  type Migration,
  historyStatus,
  readHistory,
  readMigrations,
} from './history'
import {
  ScriptError,
  applyMigrations,
  markApplied,
  markRolledBack,
  runScript,
  withMigrationLock,
} from './runner'

// The commands of the Prisma CLI that people run in Flare's container. The
// image has no Prisma CLI, whose engine would take more room than Flare;
// docker/prisma.js brings `bun x prisma` here instead.

const USAGE = `The Flare image answers these Prisma commands:

  bun x prisma migrate status
  bun x prisma migrate deploy
  bun x prisma migrate resolve --applied NAME
  bun x prisma migrate resolve --rolled-back NAME
  bun x prisma db execute --stdin --schema prisma/schema.prisma

Each uses DATABASE_URL, and db execute also takes --url and --file.`

/** Prints an error the way the Prisma CLI does. */
export function printError(error: unknown): void {
  const { code, message } = asDatabaseError(error)
  // Only the line, because a script for `db execute` may hold a password.
  const place =
    error instanceof ScriptError
      ? `\n\nThe statement starts on line ${error.statement.line} of the script.`
      : ''
  console.error(`Error: ${code ? `${code}\n\n` : ''}${message}${place}\n`)
}

export function databaseUrl(): string {
  const url = process.env.DATABASE_URL
  if (!url)
    throw new DatabaseError(
      'P1012',
      'Environment variable not found: DATABASE_URL.'
    )
  return url
}

const count = (migrations: Migration[]) =>
  migrations.length === 0
    ? 'No migration found in prisma/migrations'
    : `${migrations.length} migration${migrations.length > 1 ? 's' : ''} found in prisma/migrations`

/** Opens the connection, and creates the database first if there is none. */
export async function connectOrCreate(url: string): Promise<PrismaClient> {
  try {
    return await connect(url)
  } catch (error) {
    if ((error as DatabaseError).code !== 'P1003') throw error
  }
  await createDatabase(url)
  console.log('Created the database, which the server did not have yet')
  return connect(url)
}

/** Applies the pending migrations and says which. Call it under the lock. */
export async function deploy(
  client: PrismaClient,
  url: string,
  migrations: Migration[],
  signal?: AbortSignal
): Promise<void> {
  console.log(count(migrations))
  const applied = await applyMigrations(client, migrations, {
    schema: schemaOf(url),
    signal,
    onApply: (name) => console.log(`Applying migration \`${name}\``),
  })
  console.log(
    applied.length > 0
      ? 'All migrations have been successfully applied.'
      : 'No pending migrations to apply.'
  )
}

export function announceWait(): void {
  console.log('Waiting for another container or command to finish migrating...')
}

/** Prints how the folder and the database compare; 0 when they agree. */
function printStatus(
  migrations: Migration[],
  history: HistoryRow[] | null
): number {
  console.log(count(migrations))
  const { missing, unknown, failed, lastCommon } = historyStatus(
    migrations,
    history ?? []
  )
  const plural = (names: string[]) => (names.length > 1 ? 's' : '')

  if (missing.length > 0 && unknown.length === 0) {
    console.log(`Following migration${plural(missing)} have not yet been applied:
${missing.join('\n')}

To apply migrations in production run bun x prisma migrate deploy.`)
    return 1
  }
  if (missing.length > 0) {
    console.error(`Your local migration history and the migrations table from your database are different:

The last common migration is: ${lastCommon}

The migration${plural(missing)} have not yet been applied:
${missing.join('\n')}

The migration${plural(unknown)} from the database are not found locally in prisma/migrations:
${unknown.join('\n')}`)
    return 1
  }
  if (!history) {
    console.error('The current database is not managed by Prisma Migrate.')
    return 1
  }
  if (failed.length > 0) {
    console.error(`Following migration${plural(failed)} have failed:
${failed.join('\n')}

The failed migration(s) can be marked as rolled back or applied:

- If you rolled back the migration(s) manually:
bun x prisma migrate resolve --rolled-back "${failed[0]}"

- If you fixed the database manually (hotfix):
bun x prisma migrate resolve --applied "${failed[0]}"

Read more about how to resolve migration issues in a production database:
https://pris.ly/d/migrate-resolve`)
    return 1
  }
  console.log('Database schema is up to date!')
  return 0
}

const OPTIONS = {
  schema: { type: 'string' },
  applied: { type: 'string' },
  'rolled-back': { type: 'string' },
  url: { type: 'string' },
  stdin: { type: 'boolean' },
  file: { type: 'string' },
} satisfies ParseArgsOptionsConfig

type Options = ReturnType<
  typeof parseArgs<{ options: typeof OPTIONS }>
>['values']

/** Where the schema file is, which decides which migrations are meant. */
function migrationsFolder({ schema }: Options, root: string): string {
  if (schema === undefined) return path.join(root, 'prisma', 'migrations')
  if (!existsSync(schema))
    throw new Error(
      `Could not load \`--schema\` from provided path \`${schema}\`: file or directory not found`
    )
  return path.join(path.dirname(path.resolve(schema)), 'migrations')
}

async function withClient<T>(
  client: PrismaClient,
  task: (client: PrismaClient) => Promise<T>
): Promise<T> {
  try {
    return await task(client)
  } finally {
    await client.$disconnect()
  }
}

async function deployCommand(options: Options, root: string): Promise<number> {
  const migrations = await readMigrations(migrationsFolder(options, root))
  const url = databaseUrl()
  return withClient(await connectOrCreate(url), async (client) => {
    console.log(describeDatabase(url))
    await withMigrationLock(client, () => deploy(client, url, migrations), {
      onWait: announceWait,
    })
    return 0
  })
}

async function statusCommand(options: Options, root: string): Promise<number> {
  const migrations = await readMigrations(migrationsFolder(options, root))
  const url = databaseUrl()
  return withClient(await connect(url), async (client) => {
    console.log(describeDatabase(url))
    return printStatus(migrations, await readHistory(client))
  })
}

async function resolveCommand(options: Options, root: string): Promise<number> {
  const { applied, 'rolled-back': rolledBack } = options
  if (applied && rolledBack)
    throw new Error('Pass either --applied or --rolled-back, not both.')
  const migrations = await readMigrations(migrationsFolder(options, root))
  const url = databaseUrl()
  if (applied) {
    await withClient(await connect(url), (client) =>
      withMigrationLock(client, () => markApplied(client, migrations, applied))
    )
    console.log(`Migration ${applied} marked as applied.`)
  } else if (rolledBack) {
    await withClient(await connect(url), (client) =>
      withMigrationLock(client, () => markRolledBack(client, rolledBack))
    )
    console.log(`Migration ${rolledBack} marked as rolled back.`)
  } else {
    throw new Error(`--applied or --rolled-back must be part of the command like:
bun x prisma migrate resolve --applied 20201231000000_example
bun x prisma migrate resolve --rolled-back 20201231000000_example`)
  }
  return 0
}

async function executeCommand(options: Options): Promise<number> {
  const { stdin, file, url, schema } = options
  if (stdin && file)
    throw new Error(
      '--stdin and --file cannot be used at the same time. Only 1 must be provided.'
    )
  if (!stdin && !file)
    throw new Error('Either --stdin or --file must be provided.')
  if (url && schema)
    throw new Error(
      '--url and --schema cannot be used at the same time. Only 1 must be provided.'
    )
  if (!url && !schema)
    throw new Error('Either --url or --schema must be provided.')

  if (file && !existsSync(file))
    throw new Error(`Provided --file at ${file} doesn't exist.`)

  const script = file ? await readFile(file, 'utf8') : await text(process.stdin)
  await withClient(await connect(url ?? databaseUrl()), (client) =>
    runScript(client, script)
  )
  console.log('Script executed successfully.')
  return 0
}

/** Each command with the options it takes, the same as in the Prisma CLI. */
const COMMANDS: Record<
  string,
  {
    run: (options: Options, root: string) => Promise<number>
    takes: (keyof typeof OPTIONS)[]
  }
> = {
  'migrate deploy': { run: deployCommand, takes: ['schema'] },
  'migrate status': { run: statusCommand, takes: ['schema'] },
  'migrate resolve': {
    run: resolveCommand,
    takes: ['schema', 'applied', 'rolled-back'],
  },
  'db execute': {
    run: executeCommand,
    takes: ['schema', 'url', 'stdin', 'file'],
  },
}

/**
 * Answers `prisma ARGS` and returns the exit status. `root` is the folder that
 * holds `prisma/`.
 */
export async function runPrismaCommand(
  args: string[],
  root: string
): Promise<number> {
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    console.log(USAGE)
    return 0
  }
  const name = args.slice(0, 2).join(' ')
  const command = COMMANDS[name]
  if (!command) {
    // Not the options, which may hold a password: `--from-url "$DATABASE_URL"`.
    const [asked] = /^[^\s=]+( [a-z]+)?/.exec(args.join(' ')) ?? args
    console.error(
      `The Flare image has no \`prisma ${asked}\`; run it with DATABASE_URL set in a checkout of Flare's source (https://github.com/FlintSH/Flare) after \`bun install\`.`
    )
    return 1
  }
  let options: Options
  try {
    options = parseArgs({
      args: args.slice(2),
      options: Object.fromEntries(
        command.takes.map((option) => [option, OPTIONS[option]])
      ),
    }).values
  } catch (error) {
    const { code, message } = error as Error & { code?: string }
    // The message quotes an argument that is no option, and that may be a URL
    // with a password.
    const problem =
      code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL'
        ? `\`prisma ${name}\` takes nothing but options`
        : message
    console.error(`${problem}\n\n${USAGE}`)
    return 1
  }
  try {
    return await command.run(options, root)
  } catch (error) {
    printError(error)
    return 1
  }
}
