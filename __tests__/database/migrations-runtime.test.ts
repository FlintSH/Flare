import type { PrismaClient } from '@prisma/client'
import { type ChildProcess, spawn } from 'node:child_process'
import { type AddressInfo, createServer } from 'node:net'
import path from 'node:path'
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import {
  connect,
  createDatabase,
  quoteName,
} from '@/lib/database/migrations/connection'
import {
  type Migration,
  checksum,
  readMigrations,
  recordStart,
} from '@/lib/database/migrations/history'
import {
  applyMigrations,
  markApplied,
  markRolledBack,
  runScript,
  withMigrationLock,
} from '@/lib/database/migrations/runner'

import { type RunQuery, readCatalog } from '../fixtures/database-catalog'
import { testDatabaseUrl } from '../helpers/database'

// Everything here runs against real databases. The suite's own is only
// a way in: each case creates its own beside it, so the user has to be allowed
// to, and drops it at the end.
const adminUrl = testDatabaseUrl('migrations')
const suite = adminUrl ? describe : describe.skip

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const NAME = 'flare_test_migrations'
const repo = path.resolve(__dirname, '../..')

const databases = new Set<string>()
const clients = new Set<PrismaClient>()
const children = new Set<ChildProcess>()
let admin: PrismaClient

/** The URL of a database of this suite that doesn't exist yet. */
async function missingDatabase(name: string): Promise<URL> {
  const url = new URL(adminUrl!)
  const database = `${NAME}_${name}`
  await admin.$executeRawUnsafe(
    `DROP DATABASE IF EXISTS ${quoteName(database)} WITH (FORCE)`
  )
  databases.add(database)
  url.pathname = `/${database}`
  return url
}

async function emptyDatabase(name: string): Promise<URL> {
  const url = await missingDatabase(name)
  await createDatabase(url.href)
  return url
}

async function open(url: URL): Promise<PrismaClient> {
  const client = await connect(url.href)
  clients.add(client)
  return client
}

const migration = (name: string, script: string): Migration => ({
  name,
  script,
})
const FIRST = migration(
  '1_first',
  `CREATE TABLE a (id int PRIMARY KEY);\nINSERT INTO a VALUES (1);\n`
)
const SECOND = migration('2_second', 'CREATE TABLE b (id int);')
const THIRD = migration('3_third', 'CREATE TABLE c (id int);')

const apply = (client: PrismaClient, migrations: Migration[]) =>
  applyMigrations(client, migrations, { schema: 'public' })

const queryWith =
  (client: PrismaClient): RunQuery =>
  <Row>(text: string) =>
    client.$queryRawUnsafe<Row[]>(text)

async function tables(client: PrismaClient): Promise<string[]> {
  const rows = await client.$queryRawUnsafe<{ name: string }[]>(
    `SELECT tablename::text AS name FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`
  )
  return rows.map(({ name }) => name).filter((n) => n !== '_prisma_migrations')
}

/** Each row of the history as `name` and what became of it. */
async function history(client: PrismaClient): Promise<string[]> {
  const rows = await client.$queryRawUnsafe<{ entry: string }[]>(
    `SELECT migration_name || CASE
       WHEN rolled_back_at IS NOT NULL THEN ' rolled back'
       WHEN finished_at IS NOT NULL THEN ' finished' ELSE ' failed' END AS entry
     FROM _prisma_migrations ORDER BY started_at`
  )
  return rows.map(({ entry }) => entry)
}

/** Runs a program with `DATABASE_URL` set, as the container does. */
function run(url: string, ...args: string[]) {
  const child = spawn('bun', args, {
    cwd: repo,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      DATABASE_URL: url,
      // The Prisma CLI otherwise asks whether there is a newer one.
      CHECKPOINT_DISABLE: '1',
      PRISMA_HIDE_UPDATE_MESSAGE: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  children.add(child)
  const output = { text: '' }
  child.stdout.on('data', (chunk: Buffer) => (output.text += chunk))
  child.stderr.on('data', (chunk: Buffer) => (output.text += chunk))
  const ended = new Promise<number | null>((resolve) =>
    child.once('close', (code) => {
      children.delete(child)
      resolve(code)
    })
  )
  return { child, output, ended }
}

const PREPARE = 'server/prepare.ts'
const START = 'server/start.ts'
const PRISMA_CLI = 'node_modules/prisma/build/index.js'

/** Waits for a program to end and returns its exit status and output. */
async function result(program: ReturnType<typeof run>) {
  const status = await program.ended
  return { status, text: program.output.text }
}

suite('database migrations', () => {
  let all: Migration[]
  beforeAll(async () => {
    admin = await connect(adminUrl!)
    all = await readMigrations(path.join(repo, 'prisma', 'migrations'))
  })
  afterEach(async () => {
    for (const child of children) child.kill('SIGKILL')
    children.clear()
    await Promise.all([...clients].map((client) => client.$disconnect()))
    clients.clear()
  })
  afterAll(async () => {
    for (const database of databases)
      await admin.$executeRawUnsafe(
        `DROP DATABASE IF EXISTS ${quoteName(database)} WITH (FORCE)`
      )
    await admin.$disconnect()
  })

  describe('scripts', () => {
    it('keeps nothing of a script that fails, not even at its commit', async () => {
      const client = await open(await emptyDatabase('atomic'))
      await expect(
        runScript(client, 'CREATE TABLE a (id int);\nSELECT 1/0;')
      ).rejects.toMatchObject({ meta: { code: '22012' } })
      await expect(
        runScript(
          client,
          `CREATE TABLE a (id int UNIQUE DEFERRABLE INITIALLY DEFERRED);
           INSERT INTO a VALUES (1), (1);`
        )
      ).rejects.toMatchObject({ meta: { code: '23505' } })
      expect(await tables(client)).toEqual([])
    })

    it('refuses a script with a transaction of its own', async () => {
      const client = await open(await emptyDatabase('commit'))
      await expect(
        runScript(client, 'BEGIN; CREATE TABLE a (id int); COMMIT;')
      ).rejects.toMatchObject({ meta: { code: '0A000' } })
      // Alone it would stay open and undo what came after it.
      await expect(runScript(client, 'BEGIN;')).rejects.toMatchObject({
        meta: { code: '0A000' },
      })
      expect(await tables(client)).toEqual([])
    })

    it('takes a script without statements', async () => {
      const client = await open(await emptyDatabase('comment'))
      await runScript(client, '-- nothing to do\n')
    })

    it('takes any text a script may hold', async () => {
      const client = await open(await emptyDatabase('quotes'))
      const text = "it's \\ E'\\' $$ $flare_do$ $flare_script$"
      await runScript(
        client,
        `CREATE TABLE a (t text); INSERT INTO a VALUES ($t$${text}$t$);`
      )
      expect(await client.$queryRawUnsafe('SELECT t FROM a')).toEqual([
        { t: text },
      ])
    })

    it('runs a statement that can only run outside a transaction', async () => {
      const client = await open(await emptyDatabase('concurrently'))
      await runScript(client, FIRST.script!)
      await runScript(client, 'CREATE INDEX CONCURRENTLY by_id ON a (id);')
      await runScript(client, 'DO $$ BEGIN DELETE FROM a; COMMIT; END $$;')
      await expect(
        runScript(client, 'CREATE INDEX CONCURRENTLY i ON a (id); SELECT 1;')
      ).rejects.toMatchObject({ meta: { code: '42601' } })
    })
  })

  describe('history', () => {
    it('applies what is new and records it the way Prisma does', async () => {
      const client = await open(await emptyDatabase('records'))
      expect(await apply(client, [FIRST])).toEqual(['1_first'])
      expect(await apply(client, [FIRST, THIRD])).toEqual(['3_third'])
      expect(await apply(client, [FIRST, THIRD])).toEqual([])

      const rows = await client.$queryRawUnsafe(
        `SELECT id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' AS uuid, checksum,
           migration_name, logs, rolled_back_at, applied_steps_count,
           started_at <= finished_at AS timed
         FROM _prisma_migrations ORDER BY started_at`
      )
      expect(rows).toEqual(
        [FIRST, THIRD].map(({ name, script }) => ({
          uuid: true,
          checksum: checksum(script!),
          migration_name: name,
          logs: null,
          rolled_back_at: null,
          applied_steps_count: 1,
          timed: true,
        }))
      )
    })

    it('leaves edited migrations and those of a newer Flare alone', async () => {
      const client = await open(await emptyDatabase('edited'))
      await apply(client, [FIRST, THIRD])
      const edited = migration(FIRST.name, 'CREATE TABLE other (id int);')
      expect(await apply(client, [edited])).toEqual([])
      expect(await tables(client)).toEqual(['a', 'c'])
    })

    it('stops at a migration that fails until somebody resolves it', async () => {
      const client = await open(await emptyDatabase('failed'))
      const broken = migration(
        '2_broken',
        'CREATE TABLE b (id int);\nINSERT INTO a VALUES (1);\n'
      )
      const migrations = [FIRST, broken, THIRD]
      await expect(apply(client, migrations)).rejects.toMatchObject({
        code: 'P3018',
        message: expect.stringMatching(
          /Migration name: 2_broken\n\nDatabase error code: 23505\n[^]*Key \(id\)=\(1\)/
        ),
      })
      expect(await tables(client)).toEqual(['a'])
      expect(await history(client)).toEqual([
        '1_first finished',
        '2_broken failed',
      ])
      const [{ logs }] = await client.$queryRawUnsafe<{ logs: string }[]>(
        `SELECT logs FROM _prisma_migrations WHERE migration_name = '2_broken'`
      )
      expect(logs).toContain('Database error code: 23505')

      await expect(apply(client, migrations)).rejects.toMatchObject({
        code: 'P3009',
        message: expect.stringMatching(
          /The `2_broken` migration started at [-\d]+ [:\d]+\.\d{6} UTC failed/
        ),
      })

      // Undone, then tried again with the script mended.
      await markRolledBack(client, '2_broken')
      const mended = migration('2_broken', 'CREATE TABLE b (id int);')
      expect(await apply(client, [FIRST, mended, THIRD])).toEqual([
        '2_broken',
        '3_third',
      ])
      expect(await history(client)).toEqual([
        '1_first finished',
        '2_broken rolled back',
        '2_broken finished',
        '3_third finished',
      ])
    })

    it('takes a failed migration for applied once somebody says so', async () => {
      const client = await open(await emptyDatabase('resolved'))
      const broken = migration('2_broken', 'SELECT 1/0;')
      const migrations = [FIRST, broken, THIRD]
      await expect(apply(client, migrations)).rejects.toThrow()
      await markApplied(client, migrations, '2_broken')
      expect(await apply(client, migrations)).toEqual(['3_third'])

      const refused = (code: string) => ({ code })
      await expect(
        markApplied(client, migrations, '2_broken')
      ).rejects.toMatchObject(refused('P3008'))
      await expect(
        markApplied(client, migrations, 'nope')
      ).rejects.toMatchObject(refused('P3017'))
      await expect(markRolledBack(client, 'nope')).rejects.toMatchObject(
        refused('P3011')
      )
      await expect(markRolledBack(client, '1_first')).rejects.toMatchObject(
        refused('P3012')
      )
    })

    it('resolves the open tries of the migration it is told about', async () => {
      const client = await open(await emptyDatabase('tries'))
      await apply(client, [FIRST])
      for (const name of ['2_broken', '2_broken', THIRD.name])
        await recordStart(client, name, '')
      await markRolledBack(client, '2_broken')
      expect(await history(client)).toEqual([
        '1_first finished',
        '2_broken rolled back',
        '2_broken rolled back',
        '3_third failed',
      ])

      const times = () =>
        client.$queryRawUnsafe(
          `SELECT rolled_back_at::text FROM _prisma_migrations
           WHERE migration_name = '2_broken' ORDER BY started_at LIMIT 2`
        )
      const before = await times()
      await recordStart(client, '2_broken', '')
      await markRolledBack(client, '2_broken')
      expect(await times()).toEqual(before)

      await markApplied(client, [THIRD], THIRD.name)
      expect(await history(client)).toEqual([
        '1_first finished',
        '2_broken rolled back',
        '2_broken rolled back',
        '3_third rolled back',
        '2_broken rolled back',
        '3_third finished',
      ])
    })

    it('leaves a database alone that somebody else filled', async () => {
      const client = await open(await emptyDatabase('filled'))
      // PostGIS brings this table to an otherwise empty database.
      await client.$executeRawUnsafe('CREATE TABLE spatial_ref_sys (id int)')
      expect(await apply(client, [FIRST])).toEqual(['1_first'])
      await client.$executeRawUnsafe('DROP TABLE _prisma_migrations')
      await expect(apply(client, [FIRST])).rejects.toMatchObject({
        code: 'P3005',
      })
      expect(await tables(client)).toEqual(['a', 'spatial_ref_sys'])

      // The way out that the error's link describes.
      await markApplied(client, [FIRST, THIRD], '1_first')
      expect(await apply(client, [FIRST, THIRD])).toEqual(['3_third'])
    })

    it('says which migration has no script, before anything after it', async () => {
      const client = await open(await emptyDatabase('no_script'))
      const empty = { name: '2_empty', script: null }
      await expect(apply(client, [FIRST, empty, THIRD])).rejects.toMatchObject({
        code: 'P3015',
      })
      expect(await history(client)).toEqual(['1_first finished'])
      await markApplied(client, [migration('2_empty', '')], '2_empty')
      expect(await apply(client, [FIRST, empty, THIRD])).toEqual(['3_third'])
    })

    it('works in the schema that DATABASE_URL names', async () => {
      const url = await emptyDatabase('schema')
      url.searchParams.set('schema', 'My Schema')
      const client = await open(url)
      const run = () =>
        applyMigrations(client, [FIRST], { schema: 'My Schema' })
      expect(await run()).toEqual(['1_first'])
      expect(await run()).toEqual([])
      const rows = await client.$queryRawUnsafe(
        `SELECT schemaname::text, tablename::text FROM pg_tables
         WHERE schemaname NOT IN ('pg_catalog', 'information_schema') ORDER BY 2`
      )
      expect(rows).toEqual([
        { schemaname: 'My Schema', tablename: '_prisma_migrations' },
        { schemaname: 'My Schema', tablename: 'a' },
      ])
    })

    it('stops between two migrations when Flare is stopped', async () => {
      const client = await open(await emptyDatabase('stopped'))
      const applyAndStop = (migrations: Migration[]) => {
        const stop = new AbortController()
        return applyMigrations(client, migrations, {
          schema: 'public',
          signal: stop.signal,
          onApply: () => stop.abort(),
        })
      }
      // An empty database gets all of them or none.
      await expect(applyAndStop([FIRST, SECOND, THIRD])).rejects.toMatchObject({
        name: 'AbortError',
      })
      expect(await tables(client)).toEqual([])

      await apply(client, [FIRST])
      await expect(applyAndStop([FIRST, SECOND, THIRD])).rejects.toMatchObject({
        name: 'AbortError',
      })
      expect(await history(client)).toEqual([
        '1_first finished',
        '2_second finished',
      ])
    })

    it('fills an empty database in one transaction, if it can', async () => {
      const transactions = async (client: PrismaClient) => {
        const [{ count }] = await client.$queryRawUnsafe<{ count: number }[]>(
          'SELECT count(DISTINCT xmin::text)::int AS count FROM _prisma_migrations'
        )
        return count
      }
      const one = await open(await emptyDatabase('one'))
      expect(await apply(one, all)).toEqual(all.map(({ name }) => name))
      expect(await transactions(one)).toBe(1)

      // This one can't, and has to be applied after what comes before it.
      const concurrent = migration(
        '2_concurrent',
        'CREATE INDEX CONCURRENTLY by_id ON a (id);'
      )
      const several = await open(await emptyDatabase('several'))
      expect(await apply(several, [FIRST, concurrent, THIRD])).toEqual([
        '1_first',
        '2_concurrent',
        '3_third',
      ])
      expect(await transactions(several)).toBe(3)
    })
  })

  it('applies every migration when Prisma expects PgBouncer', async () => {
    const url = await missingDatabase('pgbouncer')
    url.searchParams.set('pgbouncer', 'true')
    await createDatabase(url.href)
    const client = await open(url)
    // Every statement now runs in a transaction, which not all of them can.
    await expect(
      runScript(client, 'CREATE INDEX CONCURRENTLY i ON pg_class (oid);')
    ).rejects.toMatchObject({ meta: { code: '25001' } })
    expect(await apply(client, all)).toEqual(all.map(({ name }) => name))
  })

  it('lets one of two migrate while the other waits', async () => {
    const url = await emptyDatabase('together')
    const pair = await Promise.all([open(url), open(url)])
    const applied = await Promise.all(
      pair.map((client) =>
        withMigrationLock(client, () => apply(client, [FIRST, THIRD]))
      )
    )
    expect(applied.toSorted((a, b) => a.length - b.length)).toEqual([
      [],
      ['1_first', '3_third'],
    ])
    await expect(
      withMigrationLock(pair[0], () =>
        withMigrationLock(pair[1], async () => {}, { waitMs: 200 })
      )
    ).rejects.toMatchObject({ code: 'P1002' })
  })

  it('goes on without the text index in a large library or without pg_trgm', async () => {
    const client = await open(await emptyDatabase('text_index'))
    const script = all.find(({ name }) =>
      name.endsWith('_text_search_index')
    )!.script!
    const indexes = async () =>
      (
        await client.$queryRaw<{ name: string }[]>`
          SELECT indexname::text AS name FROM pg_indexes
          WHERE tablename = 'File' ORDER BY 1`
      ).map(({ name }) => name)
    for (const statement of [
      'CREATE TABLE "File" (name text, "ocrText" text)',
      'ALTER TABLE "File" ALTER "ocrText" SET STORAGE EXTERNAL',
      `INSERT INTO "File" SELECT 'a', repeat('text ', 1000) FROM generate_series(1, 2000)`,
    ])
      await client.$executeRawUnsafe(statement)
    await runScript(client, script)
    expect(await indexes()).toEqual([])

    for (const statement of [
      'TRUNCATE "File"',
      'CREATE SCHEMA other',
      'CREATE EXTENSION pg_trgm SCHEMA other',
    ])
      await client.$executeRawUnsafe(statement)
    await runScript(client, script)
    expect(await indexes()).toEqual([])

    await client.$executeRawUnsafe('DROP EXTENSION pg_trgm')
    await runScript(client, script)
    expect(await indexes()).toEqual([
      'File_name_trgm_idx',
      'File_ocrText_trgm_idx',
    ])
  })

  it('says why it could not create the database', async () => {
    const url = await missingDatabase('not_allowed')
    const role = `${NAME}_role`
    await admin.$executeRawUnsafe(`DROP ROLE IF EXISTS ${role}`)
    await admin.$executeRawUnsafe(`CREATE ROLE ${role} LOGIN PASSWORD 'test'`)
    try {
      url.username = role
      url.password = 'test'
      await expect(createDatabase(url.href)).rejects.toMatchObject({
        code: '42501',
      })
    } finally {
      await admin.$executeRawUnsafe(`DROP ROLE ${role}`)
    }
  })

  it('and the Prisma CLI see nothing to do after each other', async () => {
    const ours = await emptyDatabase('ours')
    const theirs = await emptyDatabase('theirs')
    const [client] = await Promise.all([
      open(ours).then(async (opened) => {
        await apply(opened, all)
        return opened
      }),
      result(run(theirs.href, PRISMA_CLI, 'migrate', 'deploy')).then((cli) =>
        expect(cli).toMatchObject({ status: 0 })
      ),
    ])
    const other = await open(theirs)
    expect(await apply(other, all)).toEqual([])
    expect(await history(client)).toEqual(await history(other))
    const catalog = await readCatalog(queryWith(client))
    expect(catalog.length).toBeGreaterThan(500)
    expect(catalog).toEqual(await readCatalog(queryWith(other)))

    const [status, diff] = await Promise.all([
      result(run(ours.href, PRISMA_CLI, 'migrate', 'status')),
      result(
        run(
          ours.href,
          PRISMA_CLI,
          'migrate',
          'diff',
          '--exit-code',
          `--from-url=${ours.href}`,
          '--to-schema-datamodel=prisma/schema.prisma'
        )
      ),
    ])
    expect(status).toMatchObject({ status: 0 })
    expect(status.text).toContain('Database schema is up to date!')
    expect(diff).toMatchObject({ status: 0 })
  })

  describe('server/prepare.ts', () => {
    it('readies a missing database for two containers at once', async () => {
      const url = (await missingDatabase('start')).href
      const starts = await Promise.all(
        [run(url, PREPARE), run(url, PREPARE)].map(result)
      )
      expect(starts).toMatchObject([{ status: 0 }, { status: 0 }])
      const client = await open(new URL(url))
      expect(await history(client)).toEqual(
        all.map(({ name }) => `${name} finished`)
      )

      const again = await result(run(url, PREPARE))
      expect(again.status).toBe(0)
      expect(again.text).toContain('No pending migrations to apply.')

      // The commands people run in the container.
      const [status, other] = await Promise.all([
        result(run(url, PREPARE, 'prisma', 'migrate', 'status')),
        result(run(url, PREPARE, 'prisma', 'studio')),
      ])
      expect(status).toMatchObject({ status: 0 })
      expect(status.text).toContain('Database schema is up to date!')
      expect(other).toMatchObject({ status: 1 })
      expect(other.text).toContain('bun install')
    })

    it('stops with the first error', async () => {
      const url = await emptyDatabase('error')
      const client = await open(url)
      await client.$executeRawUnsafe('CREATE TABLE foreign_table (id int)')
      const filled = await result(run(url.href, PREPARE))
      expect(filled.status).toBe(1)
      expect(filled.text).toMatch(/P3005[^]*Failed to run migrations\s*$/)

      const wrong = await result(run('mysql://localhost/flare', PREPARE))
      expect(wrong.status).toBe(1)
      expect(wrong.text).toMatch(/P1012[^]*Failed to initialize database\s*$/)
    })

    it('notices a database that starts to listen, and spares one that refuses', async () => {
      // Takes a login and hangs up, like a proxy whose database is away. A look
      // whether the port is open sends nothing.
      const logins: number[] = []
      const server = createServer((socket) => {
        socket.on('error', () => {})
        socket.once('data', () => {
          logins.push(Date.now())
          socket.destroy()
        })
      })
      const listen = (port: number) =>
        new Promise<void>((resolve) =>
          server.listen(port, '127.0.0.1', resolve)
        )
      await listen(0)
      const { port } = server.address() as AddressInfo
      await new Promise((resolve) => server.close(resolve))

      const program = run(`postgresql://flare@127.0.0.1:${port}/flare`, PREPARE)
      try {
        await vi.waitFor(
          () => expect(program.output.text).toContain('Trying again'),
          { timeout: 30_000 }
        )
        const start = Date.now()
        await listen(port)
        await new Promise((resolve) => setTimeout(resolve, 5000))
        expect(logins[0] - start).toBeLessThan(1500)
        // Pauses of 0.1, 0.2, 0.4, 0.8, 1.6 and 2 seconds.
        expect(logins.length).toBeGreaterThan(2)
        expect(logins.length).toBeLessThan(8)
      } finally {
        program.child.kill('SIGTERM')
        server.close()
      }
      expect(await program.ended).toBe(143)
    })

    it.each([
      ['SIGTERM', 143],
      ['SIGINT', 130],
    ] as const)(
      'ends on %s while it waits for the database',
      async (signal, status) => {
        const url = new URL(adminUrl!)
        url.port = '1'
        const program = run(url.href, PREPARE)
        await vi.waitFor(
          () => expect(program.output.text).toContain('Trying again'),
          { timeout: 30_000 }
        )
        program.child.kill(signal)
        expect(await program.ended).toBe(status)
        expect(program.output.text).toMatch(/Stopping before Flare starts\s*$/)
      }
    )
  })

  describe('server/start.ts', () => {
    afterEach(() => vi.unstubAllEnvs())

    /** Starts Flare as the image does, and stops it once it listens and `check` passes. */
    async function start(url: URL, check?: () => Promise<void>) {
      const probe = createServer()
      await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done))
      vi.stubEnv('PORT', String((probe.address() as AddressInfo).port))
      vi.stubEnv('FLARE_LISTEN_HOST', '127.0.0.1')
      await new Promise((done) => probe.close(done))

      const program = run(url.href, START)
      await vi.waitFor(
        async () => {
          expect(program.output.text).toContain('listening on')
          await check?.()
        },
        { timeout: 30_000 }
      )
      program.child.kill('SIGTERM')
      return result(program)
    }

    it('prepares the database only when there is something to do', async () => {
      const url = await emptyDatabase('entry')
      const first = await start(url)
      expect(first).toMatchObject({ status: 0 })
      expect(first.text).toContain('Running database migrations')
      const client = await open(url)
      expect(await history(client)).toEqual(
        all.map(({ name }) => `${name} finished`)
      )

      const second = await start(url)
      expect(second).toMatchObject({ status: 0 })
      expect(second.text).toContain('Database is up to date.')
      expect(second.text).not.toContain('Running')

      const user = await client.user.create({
        data: { name: 'test', urlId: 'test', uploadToken: 'test' },
      })
      const { id } = await client.file.create({
        data: {
          name: 'a.txt',
          urlPath: '/a.txt',
          mimeType: 'text/plain',
          size: 1,
          path: 'a.txt',
          password: 'legacy secret',
          userId: user.id,
        },
      })
      const third = await start(url, async () => {
        const file = await client.file.findUniqueOrThrow({ where: { id } })
        expect(file.password).toMatch(/^\$argon2id\$/)
      })
      expect(third).toMatchObject({ status: 0 })

      // A migration is missing, but its tables are already there.
      await client.$executeRaw`DELETE FROM _prisma_migrations WHERE migration_name = ${all[0].name}`
      for (const code of ['P3018', 'P3009']) {
        const failed = await result(run(url.href, START))
        expect(failed).toMatchObject({ status: 1 })
        expect(failed.text).toContain(code)
        expect(failed.text).not.toContain('listening on')
      }
    })

    it('leaves the only connection of a limited user to prepare.ts', async () => {
      const url = await emptyDatabase('limited')
      const role = `${NAME}_limited`
      await admin.$executeRawUnsafe(`DROP ROLE IF EXISTS ${role}`)
      await admin.$executeRawUnsafe(
        `CREATE ROLE ${role} LOGIN PASSWORD 'test' CONNECTION LIMIT 1`
      )
      try {
        await admin.$executeRawUnsafe(
          `ALTER DATABASE ${quoteName(url.pathname.slice(1))} OWNER TO ${role}`
        )
        url.username = role
        url.password = 'test'
        url.searchParams.set('connection_limit', '1')
        const limited = await start(url)
        expect(limited).toMatchObject({ status: 0 })
        expect(limited.text).toContain('Running database migrations')
      } finally {
        // The database goes first, as the role owns it.
        await missingDatabase('limited')
        await admin.$executeRawUnsafe(`DROP ROLE ${role}`)
      }
    })
  })
})
