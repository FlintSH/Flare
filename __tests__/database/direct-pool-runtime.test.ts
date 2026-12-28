import { type ChildProcess, spawn } from 'node:child_process'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { testDatabaseUrl } from '../helpers/database'

// The direct pool runs only under Bun and outside test runs, so each case
// starts __tests__/fixtures/direct-pool-child.ts, or the script it names, in
// its own Bun process against a disposable, migrated database.
const databaseUrl = testDatabaseUrl('direct_pool')
const suite = databaseUrl ? describe : describe.skip

vi.setConfig({ testTimeout: 60_000 })

// Each child gets a deadline inside the test timeout, and any child still
// running after a test is killed, so a stalled query can't keep holding
// connections.
const CHILD_DEADLINE_MS = 45_000
const children = new Set<ChildProcess>()
afterEach(() => {
  for (const child of children) child.kill('SIGKILL')
  children.clear()
})

const repo = path.resolve(__dirname, '../..')
const LOCATION = 'https://example.com/%F0%9F%98%80/%C3%BCn%C3%AF?q=a%20b'

interface Run {
  result: Record<string, unknown>
  logs: string[]
}

async function run(
  scenario: string,
  params: Record<string, string>,
  extraEnv: Record<string, string> = {},
  script = 'fixtures/direct-pool-child'
): Promise<Run> {
  const url = new URL(databaseUrl!)
  url.searchParams.set('schema', 'public')
  url.searchParams.set('application_name', `flare-direct-pool-${scenario}`)
  for (const [key, value] of Object.entries(params))
    url.searchParams.set(key, value)

  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env))
    if (value !== undefined && !key.startsWith('VITEST')) env[key] = value
  delete env.FLARE_PG_POOL_MAX
  Object.assign(env, {
    NODE_ENV: 'production',
    LOG_LEVEL: 'info',
    DATABASE_URL: url.toString(),
    ...extraEnv,
  })

  const child = spawn('bun', [`__tests__/${script}.ts`, scenario], {
    cwd: repo,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  children.add(child)
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()))
  child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()))
  const code = await new Promise<number | null>((resolve, reject) => {
    const deadline = setTimeout(() => {
      child.kill('SIGKILL')
      reject(
        new Error(
          `child ran past ${CHILD_DEADLINE_MS / 1000} s: ${stderr || stdout}`
        )
      )
    }, CHILD_DEADLINE_MS)
    child.once('exit', (exitCode) => {
      clearTimeout(deadline)
      children.delete(child)
      resolve(exitCode)
    })
  })
  const line = stdout.split('\n').find((text) => text.startsWith('RESULT '))
  if (code !== 0 || !line)
    throw new Error(`child exited ${code}: ${stderr || stdout}`)
  const logs = stdout
    .split('\n')
    .filter((text) => text.startsWith('{'))
    .map((text) => (JSON.parse(text) as { msg?: string }).msg ?? '')
  return { result: JSON.parse(line.slice('RESULT '.length)), logs }
}

const file = {
  name: 'hello.txt',
  // Read as an object, not as text: access rules read the expiry in it.
  uploadOptions: { expiresAt: '2026-01-01T10:00:00.000Z' },
}

suite('direct PostgreSQL pool under Bun', () => {
  it('saves counts and read events in groups, past a locked row, and leaves reads free', async () => {
    const { result } = await run(
      'counts',
      { connection_limit: '4' },
      {},
      'fixtures/counts-child'
    )
    expect(result.error).toBeUndefined()
    // A redirect reads on the pool's first connection. Its click opens one
    // for writes, which its audit event uses too.
    expect(result.status).toBe(307)
    expect(result.connectionsBefore).toEqual({ probe: 1, link: 0, write: 0 })
    expect(result.connectionsAfterClick).toEqual({
      probe: 0,
      link: 1,
      write: 1,
    })
    expect(result.whileLockedMs as number).toBeLessThan(5000)
    // A total at the end of its column stays there and stops no other.
    const others = { free: [30, 10], full: [2_147_483_647, 0], clicks: 41 }
    expect(result.whileLocked).toEqual({ locked: [0, 0], ...others })
    expect(result.totals).toEqual({ locked: [40, 0], ...others })
    expect(result.readBesideWritesMs as number).toBeLessThan(700)
    expect(result.writeConnections).toBe(2)
    expect(result.commitSetting).toEqual([{ v: 'on' }])
    expect(result.events).toBe(41)
    expect(result.event).toMatchObject({
      action: 'http.get',
      category: 'requests',
      outcome: 'success',
      actorId: null,
      actorName: 'Anonymous',
      method: 'GET',
      route: '/u/[shortCode]',
      status: 307,
      details: { durationMs: expect.any(Number) },
    })
    // Stored as UTC, whatever the server's time zone.
    expect(Math.abs(result.eventAgeMs as number)).toBeLessThan(30_000)
    // The count of a write that PostgreSQL ended is saved by the next one.
    expect(result.ended).toBe(1)
    expect(result.afterEnded).toEqual([31, 10])
  })

  it('answers visitors while writes to the file table are locked out, and other reads while it is locked altogether', async () => {
    const child = (scenario: string) =>
      run(
        scenario,
        { connection_limit: '4' },
        {},
        'database/locked-table-child'
      )
    const { result } = await child('locked-table')
    expect(result).toMatchObject({
      onPool: true,
      countedInLookup: true,
      views: 25,
    })
    type Waited = { readMs: number; visitsMs: number }
    const { writesLocked, readsLocked } = result as Record<string, Waited>
    expect(writesLocked.readMs).toBeLessThan(3000)
    expect(writesLocked.visitsMs).toBeLessThan(5000)
    expect(readsLocked.readMs).toBeLessThan(3000)
    // A pooler that refuses the time limit for locks doesn't turn the pool off.
    expect((await child('pooler')).result).toEqual({
      onPool: true,
      countedInLookup: true,
      views: 1,
    })
  })

  it('connects with sslmode=prefer to a server without TLS, and redirects with an encoded Location', async () => {
    const { result, logs } = await run('prefer', {
      sslmode: 'prefer',
      connection_limit: '2',
    })
    expect(result.error).toBeUndefined()
    // Prisma answered while the pool connected; Bun's own prefer would wait
    // 10 seconds and fail.
    expect(result.firstRedirect).toMatchObject({
      status: 307,
      location: LOCATION,
    })
    // Both stay well under the 10-second connection timeout.
    expect((result.firstRedirect as { ms: number }).ms).toBeLessThan(5000)
    expect(result.readyAfterMs).toEqual(expect.any(Number))
    expect(result.readyAfterMs as number).toBeLessThan(8000)
    expect(result.redirect).toMatchObject({ status: 307, location: LOCATION })
    expect(result.file).toMatchObject(file)
    expect(result.clicks).toBe(2)
    expect(logs).toContain('Direct PostgreSQL pool connected')
  })

  it('reads library pages as the models do, plans each one afresh and leaves connections free', async () => {
    // UTC timestamps must not move with the server's time zone.
    const url = { options: '-c TimeZone=Asia/Kolkata' }
    const [pool, single] = await Promise.all([
      run('lists', url),
      // Lists never take the last connection, so here Prisma reads them.
      run('lists', url, { FLARE_PG_POOL_MAX: '1' }),
    ])
    for (const { result } of [pool, single]) {
      expect(result.error).toBeUndefined()
      expect(result.pages).toMatchObject({ compared: 126, different: [] })
      expect((result.pages as { files: number }).files).toBeGreaterThan(300)
      expect(result.poolBesideWaitingLists).toBe(true)
    }
    expect(pool.result.plans).toMatchObject({ kept: 0 })
    expect((pool.result.plans as { fresh: number }).fresh).toBeGreaterThan(100)
    expect(single.result.plans).toEqual({ fresh: 0, kept: 0 })
  })

  it('runs short queries on the connection that searches leave free', async () => {
    const { result } = await run(
      'searches',
      {},
      {},
      'database/long-queries-child'
    )
    expect(result).toEqual({
      ready: true,
      searchesStillRunning: [3, 3, 3, 3, 3, 3],
    })
  })

  it('connects when the URL carries parameters Prisma ignores or maps', async () => {
    const { result, logs } = await run('ignored', {
      sslrootcert: '/nonexistent/root.pem',
      channel_binding: 'prefer',
      sslpassword: 'unused',
      max_connection_lifetime: '600',
      max_idle_connection_lifetime: '60',
      connection_limit: '2',
    })
    expect(result.error).toBeUndefined()
    expect(result.readyAfterMs).toEqual(expect.any(Number))
    expect(result.redirect).toMatchObject({ status: 307, location: LOCATION })
    expect(result.file).toMatchObject(file)
    expect(result.clicks).toBe(2)
    expect(logs).toContain('Direct PostgreSQL pool connected')
  })

  it('keeps a thumbnail with its file, for its width and path, and no longer', async () => {
    const { result } = await run('thumbnail', { connection_limit: '2' })
    expect(result.error).toBeUndefined()
    expect(result.readyAfterMs).toEqual(expect.any(Number))
    expect(result.saved).toBe('second')
    expect(result.otherWidth).toBeUndefined()
    expect(result.otherPath).toBeUndefined()
    expect(result.unreadable).toBeUndefined()
    expect(result.afterDelete).toBeUndefined()
    expect(result.rows).toBe(0)
  })

  it('adds a view for a share page it sends, and none for a HEAD request', async () => {
    const { result } = await run(
      'page-views',
      { connection_limit: '2' },
      {},
      'database/share-page-views-child'
    )
    expect(result.error).toBeUndefined()
    expect(result.first).toEqual([200, 1])
    expect(result.get).toEqual([200, 1])
    expect(result.head).toEqual([200, 0])
  })

  it('sends a file from disk and then from memory when no header can hold its type', async () => {
    const { result } = await run(
      'raw',
      { connection_limit: '2' },
      {},
      'database/unsendable-type-child'
    )
    expect(result.error).toBeUndefined()
    const answer = [200, 'application/octet-stream', 'hello']
    expect(result.answers).toEqual([answer, answer, answer])
    expect(result.fromMemory).toBe(true)
  })

  it('asks the database the same for a private file as for a missing one', async () => {
    const { result } = await run(
      'private-lookup',
      { connection_limit: '4' },
      {},
      'database/private-lookup-child'
    )
    expect(result.error).toBeUndefined()
    for (const [link, [hidden, missing]] of Object.entries(
      result.links as Record<string, [{ status: number }, { status: number }]>
    )) {
      expect(hidden.status, link).toBe(404)
      expect(hidden, link).toEqual(missing)
    }
  })

  it('stays off with one warning for a parameter it cannot read, and Prisma serves', async () => {
    const { result, logs } = await run('unsupported', {
      target_session_attrs: 'read-write',
      connection_limit: '2',
    })
    expect(result.error).toBeUndefined()
    expect(result.readyAfterMs).toBeNull()
    expect(result.firstRedirect).toMatchObject({
      status: 307,
      location: LOCATION,
    })
    expect(result.redirect).toMatchObject({ status: 307, location: LOCATION })
    expect(result.file).toMatchObject(file)
    expect(result.clicks).toBe(2)
    expect(logs.filter((msg) => msg.startsWith('Direct PostgreSQL'))).toEqual([
      "Direct PostgreSQL pool is off: it does not read the DATABASE_URL parameter target_session_attrs. File delivery and short links use Prisma's pool instead.",
    ])
  })

  it("reads a share page's file with its owner, and the settings, as Prisma does", async () => {
    const { result } = await run(
      'reads',
      { connection_limit: '2' },
      { TZ: 'America/New_York' }
    )
    expect(result.error).toBeUndefined()
    expect(result.shared).toMatchObject({ user: { name: `O'Neil "é" 😀` } })
    expect(result.shared).toEqual(result.sharedWithPrisma)
    expect(result.settings).toEqual([false, true])
    expect(result.unreadable).toBe('refused')
    // They ran on the pool, which stays in use.
    expect(result.onPool).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/json_build_object[^]*FROM "User" u/),
        expect.stringMatching(/xmin[^]*FROM "Config"/),
      ])
    )
  })

  it('answers through Prisma when a query on the pool fails, and pauses the pool after a lost connection', async () => {
    const { result, logs } = await run('fallback', { connection_limit: '2' })
    expect(result.error).toBeUndefined()
    expect(result.readyAfterMs).toEqual(expect.any(Number))
    expect(result.afterQueryError).toBe('prisma')
    expect(result.poolAfterQueryError).toBe(true)
    expect(result.afterLostConnection).toBe('prisma')
    expect(result.poolAfterLostConnection).toBe(false)
    expect(result.fileWhilePaused).toMatchObject(file)
    expect(
      logs.filter((msg) => msg.startsWith('Direct PostgreSQL pool failed'))
    ).toHaveLength(1)
  })

  it('does not run a list or search again that PostgreSQL cancelled at its timeout', async () => {
    const { result } = await run(
      'cancelled',
      { connection_limit: '2', options: '-c statement_timeout=500' },
      {},
      'database/cancelled-query-child'
    )
    expect(result).toEqual({
      ready: true,
      answer: '57014',
      poolAfterwards: true,
    })
  })

  it('does not run a write again after the connection breaks once the write may have committed', async () => {
    const { result } = await run('lost-write', { connection_limit: '2' })
    expect(result.error).toBeUndefined()
    expect(result.readyAfterMs).toEqual(expect.any(Number))
    expect(result.afterLostConnection).toBe('looked up')
    expect(result.clicksAdded).toBe(1)
    expect(result.poolAfterLostConnection).toBe(false)
  })

  it.each(['page', 'raw'])(
    'counts a view once when the connection breaks after its lookup saved it (%s)',
    async (address) => {
      const { result, logs } = await run(
        address,
        { connection_limit: '2' },
        {},
        'database/lost-view-child'
      )
      expect(result).toEqual({
        ordinary: [200, 1],
        unanswered: [200, 1],
        broken: 1,
      })
      expect(logs).toContain('May have lost some views and downloads')
    }
  )

  it('reads who is signed in as Prisma does, and refuses a right taken away on the next request', async () => {
    const { result } = await run(
      'sign-in',
      { connection_limit: '2' },
      { TZ: 'America/New_York' }
    )
    expect(result.error).toBeUndefined()
    const { access, emailAccessRequired, ...account } =
      result.account as Record<string, unknown> & {
        access: { roles: { systemKey: string | null }[] }
      }
    expect(emailAccessRequired).toBe(false)
    expect({
      ...account,
      roles: access.roles.filter((role) => role.systemKey !== 'everyone'),
    }).toEqual(result.accountWithPrisma)
    expect(access.roles).toHaveLength(2)

    expect(result.allowed).toEqual([
      { expires: result.expires, may: true },
      {
        may: true,
        token: {
          id: expect.any(String),
          scopes: ['files:read'],
          profileId: null,
          uploadOptions: { expiresIn: { never: 1 } },
        },
      },
    ])
    expect(result.refused).toEqual({
      'session revoked': [null, true],
      'session expired': [null, true],
      'signed out everywhere': [null, true],
      'passkey required': [null, true],
      'token revoked': [null, true],
      'token expired': [null, true],
      'token scope removed': [null, true],
    })
    expect(result.withoutRole).toMatchObject([{ may: false }, { may: false }])
    // They ran on the pool, which stays in use.
    expect(result.onPool).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/JOIN "BrowserSession"/),
        expect.stringMatching(/FROM "ApiToken" t JOIN "User"/),
      ])
    )
  })

  it('answers lists and searches in one query as Prisma does, and refuses who may no longer ask', async () => {
    const answers = (url: Record<string, string>) =>
      run(
        'answers',
        url,
        {
          NEXTAUTH_SECRET: 'an answer the same either way',
          NEXTAUTH_URL: 'http://localhost',
          TZ: 'America/New_York',
        },
        'database/direct-answers-child'
      )
    const [pool, prisma] = await Promise.all([
      answers({}),
      // A parameter the pool can't read turns it off.
      answers({ target_session_attrs: 'read-write' }),
    ])
    expect(pool.result.error).toBeUndefined()
    expect(prisma.result.error).toBeUndefined()
    expect([pool.result.onPool, prisma.result.onPool]).toEqual([true, false])

    expect(prisma.result.answers).toMatchObject({
      'session, list': {
        status: 200,
        body: { data: [{ user: { urlId: 'OWNER' } }, {}, {}] },
      },
      'session, search': { status: 200, body: { data: { links: [{}] } } },
    })
    expect(pool.result.answers).toEqual(prisma.result.answers)

    const both = [401, 401, 200]
    const again = [200, 200, 200]
    expect(prisma.result.refused).toEqual({
      'session revoked': [both, again],
      'session expired': [both, again],
      'signed out everywhere': [both, again],
      'passkey required': [both, again],
      'token expired': [[200, 200, 401], again],
    })
    expect(pool.result.refused).toEqual(prisma.result.refused)
  })

  it('notes activity without waiting for sessions and tokens somebody else has locked', async () => {
    const child = 'database/activity-child'
    const { result } = await run('activity', {}, {}, child)
    expect(result.error).toBeUndefined()
    // Two sessions and a token with locked rows, and a session beside them.
    expect(result.answeredWhileLocked).toEqual([true, true])
    expect(result.notedWhileLocked).toEqual({ sessions: 1, tokens: 0 })
    // The next requests note what was locked.
    expect(result.notedAfterwards).toEqual({ sessions: 3, tokens: 1 })
  })

  it('opens connections as requests need them, up to FLARE_PG_POOL_MAX, and closes idle ones', async () => {
    const { result } = await run(
      'lazy',
      { connection_limit: '1', max_idle_connection_lifetime: '1' },
      { FLARE_PG_POOL_MAX: '3' }
    )
    expect(result.error).toBeUndefined()
    expect(result.readyAfterMs).toEqual(expect.any(Number))
    // Prisma's one connection, and the pool's first.
    expect(result.connectionsAfterReady).toBe(2)
    expect(result.connectionsAfterBurst).toBe(4)
    expect(result.connectionsAfterIdle).toBe(1)
    expect(result.sameConnection).toBe(false)
  })

  it('replaces a connection that holds many different statements, and answers what waits on it', async () => {
    const { result } = await run(
      'statements',
      {},
      { FLARE_PG_POOL_MAX: '1' },
      'database/prepared-statements-child'
    )
    expect(result).toMatchObject({ wrong: 0, connections: 1 })
    expect(result.most).toBeLessThan(150)
  })

  it('keeps its first connection open and closes the others after 30 seconds', async () => {
    const { result } = await run(
      'lazy',
      { connection_limit: '1', sslmode: 'disable' },
      { FLARE_PG_POOL_MAX: '3' }
    )
    expect(result.error).toBeUndefined()
    expect(result.idleTimeouts).toEqual([0, 30, 30])
    expect(result.connectionsAfterBurst).toBe(4)
    // Prisma's one connection, and the pool's first, which answers again.
    expect(result.connectionsAfterIdle).toBe(2)
    expect(result.sameConnection).toBe(true)
  })
})
