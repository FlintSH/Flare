import type { PrismaClient } from '@prisma/client'
import { hash as bcryptHash } from 'bcryptjs'
import { beforeEach, expect, it, vi } from 'vitest'

import { verifyPassword } from '@/lib/security/password-hash'
import { hashFilePasswords } from '@/lib/startup/file-passwords'

const logger = vi.hoisted(() => ({ info: vi.fn(), error: vi.fn() }))
vi.mock('@/lib/logger', () => ({ loggers: { startup: logger } }))

beforeEach(() => vi.clearAllMocks())

interface StoredFile {
  id: string
  name: string
  password: string | null
}

function clientWith(files: StoredFile[]) {
  const updateMany = vi.fn(
    async (_: {
      where: { id: string; password: string }
      data: { password: string }
    }) => {}
  )
  const file = { findMany: async () => files, updateMany }
  return { client: { file } as unknown as PrismaClient, updateMany }
}

it('hashes plain passwords and leaves hashes and empty ones alone', async () => {
  const { client, updateMany } = clientWith([
    { id: 'plain', name: 'a.txt', password: 'legacy secret' },
    { id: 'bcrypt', name: 'b.txt', password: await bcryptHash('x', 4) },
    { id: 'empty', name: 'c.txt', password: '' },
  ])
  await hashFilePasswords(client)

  expect(updateMany).toHaveBeenCalledOnce()
  const [{ where, data }] = updateMany.mock.calls[0]
  // Only while it is still the password that was read.
  expect(where).toEqual({ id: 'plain', password: 'legacy secret' })
  expect(await verifyPassword('legacy secret', data.password)).toBe(true)
  expect(logger.info).toHaveBeenCalledExactlyOnceWith(
    'Hashed file passwords from the first releases',
    { hashed: 1, failed: 0 }
  )
})

it('goes on after a row it cannot store, and names the file', async () => {
  const { client, updateMany } = clientWith([
    { id: '1', name: 'broken.txt', password: 'one' },
    { id: '2', name: 'fine.txt', password: 'two' },
  ])
  const locked = new Error('row is locked')
  updateMany.mockRejectedValueOnce(locked)
  await expect(hashFilePasswords(client)).resolves.toBeUndefined()

  expect(updateMany).toHaveBeenCalledTimes(2)
  expect(logger.error).toHaveBeenCalledExactlyOnceWith(
    'Could not hash a file password',
    locked,
    { file: 'broken.txt' }
  )
  expect(logger.info).toHaveBeenCalledExactlyOnceWith(
    'Hashed file passwords from the first releases',
    { hashed: 1, failed: 1 }
  )
})
