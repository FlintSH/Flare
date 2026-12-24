import type { PrismaClient } from '@prisma/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { withMigrationLock } from '@/lib/database/migrations/runner'

/** Notes every statement. */
function recordingClient(locked = [true]) {
  const sent: string[] = []
  const db = {
    async $executeRawUnsafe(text: string) {
      sent.push(text)
      return 0
    },
    async $queryRawUnsafe(text: string) {
      sent.push(text)
      return [{ locked: locked.length > 1 ? locked.shift() : locked[0] }]
    },
  }
  return { client: db as unknown as PrismaClient, sent }
}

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
    const { client } = recordingClient([false, false, true])
    const onWait = vi.fn()
    const task = vi.fn(async () => {})
    await withMigrationLock(client, task, { onWait })
    expect(task).toHaveBeenCalledOnce()
    expect(onWait).toHaveBeenCalledOnce()
  })

  it('gives up when the other one takes too long', async () => {
    const { client, sent } = recordingClient([false])
    const task = vi.fn(async () => {})
    await expect(
      withMigrationLock(client, task, { waitMs: 300 })
    ).rejects.toMatchObject({ code: 'P1002' })
    expect(task).not.toHaveBeenCalled()
    expect(sent).not.toContain(UNLOCK)
  })

  it('stops waiting when Flare is stopped', async () => {
    const { client } = recordingClient([false])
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
