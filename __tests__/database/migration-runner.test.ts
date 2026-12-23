import type { PrismaClient } from '@prisma/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  ScriptError,
  describeScriptError,
  runScript,
  withMigrationLock,
} from '@/lib/database/migrations/runner'

/** Notes every statement, and fails those that match `refused`. */
function recordingClient({
  refused,
  locked = [true],
}: { refused?: RegExp; locked?: boolean[] } = {}) {
  const sent: string[] = []
  const limits: unknown[] = []
  const db = {
    async $executeRawUnsafe(text: string) {
      sent.push(text)
      if (refused?.test(text))
        throw Object.assign(new Error('Raw query failed'), {
          name: 'PrismaClientKnownRequestError',
          code: 'P2010',
          meta: { code: '42601', message: 'ERROR: syntax error' },
        })
      return 0
    },
    async $queryRawUnsafe(text: string) {
      sent.push(text)
      return [{ locked: locked.length > 1 ? locked.shift() : locked[0] }]
    },
    async $transaction(run: (tx: unknown) => Promise<void>, given?: unknown) {
      sent.push('(begin)')
      limits.push(given)
      try {
        await run(db)
        sent.push('(commit)')
      } catch (error) {
        sent.push('(rollback)')
        throw error
      }
    },
  }
  return { client: db as unknown as PrismaClient, sent, limits }
}

const CHECK = 'SET CONSTRAINTS ALL IMMEDIATE'

describe('runScript', () => {
  it('sends a single statement on its own, as some have to be', async () => {
    const { client, sent } = recordingClient()
    await runScript(client, '-- why\nCREATE INDEX CONCURRENTLY i ON a (b);\n')
    expect(sent).toEqual(['CREATE INDEX CONCURRENTLY i ON a (b)'])
  })

  it('sends several in one transaction, which may take as long as it needs', async () => {
    const { client, sent, limits } = recordingClient()
    await runScript(client, 'SELECT 1; SELECT 2;')
    expect(sent).toEqual(['(begin)', 'SELECT 1', 'SELECT 2', CHECK, '(commit)'])
    // Prisma would otherwise undo it after five seconds.
    const longest = 2 ** 31 - 1
    expect(limits).toEqual([{ maxWait: longest, timeout: longest }])
  })

  it('sends nothing for a script without statements', async () => {
    const { client, sent } = recordingClient()
    await runScript(client, '-- nothing to do\n')
    expect(sent).toEqual([])
  })

  it('stops at the first error, undoes the rest and says where it was', async () => {
    const { client, sent } = recordingClient({ refused: /TABEL/ })
    const run = runScript(client, 'SELECT 1;\n\nCREATE TABEL a;\nSELECT 2;')
    await expect(run).rejects.toMatchObject({
      name: 'ScriptError',
      code: '42601',
      message: 'ERROR: syntax error',
      statement: { text: 'CREATE TABEL a', line: 3 },
    })
    expect(sent).toEqual([
      '(begin)',
      'SELECT 1',
      'CREATE TABEL a',
      '(rollback)',
    ])
  })

  it('goes on in a new transaction after a script ends its own', async () => {
    const { client, sent } = recordingClient()
    await runScript(client, 'BEGIN; SELECT 1; COMMIT; SELECT 2; ROLLBACK;')
    expect(sent).toEqual([
      '(begin)',
      'BEGIN',
      'SELECT 1',
      'COMMIT',
      'BEGIN',
      'SELECT 2',
      'ROLLBACK',
      CHECK,
      '(commit)',
    ])
  })

  it.each(['SELECT 1;\nBEGIN;\nSELECT 2;', '\nBEGIN'])(
    'refuses a transaction that is never committed: %j',
    async (script) => {
      const { client, sent } = recordingClient()
      await expect(runScript(client, script)).rejects.toMatchObject({
        message: expect.stringContaining('never commits it'),
        statement: { text: 'BEGIN', line: 2 },
      })
      expect(sent.at(-1)).toBe('(rollback)')
    }
  )
})

describe('describeScriptError', () => {
  it('shows the statement with its line numbers', async () => {
    const { client } = recordingClient({ refused: /TABEL/ })
    const script = 'SELECT 1;\nCREATE TABEL a (\n  id int\n);'
    const error = await runScript(client, script).catch((e: ScriptError) => e)
    expect(describeScriptError(error as ScriptError)).toBe(
      `ERROR: syntax error

Statement, from line 2:
  2 CREATE TABEL a (
  3   id int
  4 )`
    )
  })

  it('cuts a long one short', () => {
    const text = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n')
    const error = new ScriptError(new Error('no') as never, {
      text,
      line: 95,
      words: [],
    })
    const lines = describeScriptError(error).split('\n')
    expect(lines[0]).toBe('ERROR: no')
    expect(lines.slice(-2)).toEqual(['106 line 11', '    ...'])
  })
})

describe('withMigrationLock', () => {
  afterEach(() => vi.unstubAllEnvs())

  const LOCK = 'SELECT pg_try_advisory_lock(72707369) AS locked'
  const UNLOCK = 'SELECT pg_advisory_unlock(72707369)'

  it("holds Prisma's lock while the task runs", async () => {
    const { client, sent } = recordingClient()
    const result = await withMigrationLock(client, async () => {
      sent.push('(task)')
      return 'done'
    })
    expect(result).toBe('done')
    expect(sent).toEqual([LOCK, '(task)', UNLOCK])
  })

  it('frees it when the task fails', async () => {
    const { client, sent } = recordingClient()
    const task = async () => Promise.reject(new Error('no'))
    await expect(withMigrationLock(client, task)).rejects.toThrow('no')
    expect(sent).toEqual([LOCK, UNLOCK])
  })

  it('waits for another one to finish, and says so once', async () => {
    const { client } = recordingClient({ locked: [false, false, true] })
    const onWait = vi.fn()
    const task = vi.fn(async () => {})
    await withMigrationLock(client, task, { onWait })
    expect(task).toHaveBeenCalledOnce()
    expect(onWait).toHaveBeenCalledOnce()
  })

  it('gives up when the other one takes too long', async () => {
    const { client, sent } = recordingClient({ locked: [false] })
    const task = vi.fn(async () => {})
    await expect(
      withMigrationLock(client, task, { waitMs: 300 })
    ).rejects.toMatchObject({ code: 'P1002' })
    expect(task).not.toHaveBeenCalled()
    expect(sent).not.toContain(UNLOCK)
  })

  it('stops waiting when Flare is stopped', async () => {
    const { client } = recordingClient({ locked: [false] })
    const task = vi.fn(async () => {})
    await expect(
      withMigrationLock(client, task, { signal: AbortSignal.timeout(50) })
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(task).not.toHaveBeenCalled()
  })

  it.each([
    ['1', false],
    ['true', false],
    ['0', true],
    ['', true],
  ])(
    'with PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK=%j it locks: %j',
    async (value, locks) => {
      vi.stubEnv('PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK', value)
      const { client, sent } = recordingClient()
      await withMigrationLock(client, async () => {})
      expect(sent.includes(LOCK)).toBe(locks)
    }
  )
})
