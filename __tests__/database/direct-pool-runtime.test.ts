import { type ChildProcess, spawn } from 'node:child_process'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { testDatabaseUrl } from '../helpers/database'

// The direct pool runs only under Bun and outside test runs, so each case
// starts __tests__/fixtures/direct-pool-child.ts in its own Bun process
// against a disposable, migrated database.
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
  fixture = 'direct-pool-child'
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

  const child = spawn('bun', [`__tests__/fixtures/${fixture}.ts`, scenario], {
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

const file = { name: 'hello.txt' }

suite('direct PostgreSQL pool under Bun', () => {
  it('saves counts and read events in groups, past a locked row, and leaves reads free', async () => {
    const { result } = await run(
      'counts',
      { connection_limit: '4' },
      {},
      'counts-child'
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

  it('does not run a write again after the connection breaks once the write may have committed', async () => {
    const { result } = await run('lost-write', { connection_limit: '2' })
    expect(result.error).toBeUndefined()
    expect(result.readyAfterMs).toEqual(expect.any(Number))
    expect(result.afterLostConnection).toBe('looked up')
    expect(result.clicksAdded).toBe(1)
    expect(result.poolAfterLostConnection).toBe(false)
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
  })
})
