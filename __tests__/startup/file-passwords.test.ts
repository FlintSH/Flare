import type { PrismaClient } from '@prisma/client'
import { hash as bcryptHash } from 'bcryptjs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { verifyPassword } from '@/lib/security/password-hash'
import { hashFilePasswords } from '@/lib/startup/file-passwords'

const log = vi.spyOn(console, 'log')
const error = vi.spyOn(console, 'error')
beforeEach(() => {
  log.mockReset().mockImplementation(() => {})
  error.mockReset().mockImplementation(() => {})
})
afterEach(() => vi.clearAllMocks())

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
  expect(log).toHaveBeenCalledWith('Hashed 1 file passwords')
  expect(log).toHaveBeenCalledWith('Skipped 2 already hashed passwords')
})

it('goes on after a row it cannot store, and names the file', async () => {
  const { client, updateMany } = clientWith([
    { id: '1', name: 'broken.txt', password: 'one' },
    { id: '2', name: 'fine.txt', password: 'two' },
  ])
  updateMany.mockRejectedValueOnce(new Error('row is locked'))
  await expect(hashFilePasswords(client)).resolves.toBeUndefined()

  expect(updateMany).toHaveBeenCalledTimes(2)
  expect(error).toHaveBeenCalledWith(
    'Error processing file broken.txt:',
    'row is locked'
  )
  expect(error).toHaveBeenLastCalledWith('Could not hash 1 of 2 file passwords')
})

it('stops between two files when Flare is stopped', async () => {
  const { client, updateMany } = clientWith([
    { id: '1', name: 'a.txt', password: 'one' },
    { id: '2', name: 'b.txt', password: 'two' },
  ])
  const stop = new AbortController()
  updateMany.mockImplementationOnce(async () => stop.abort())
  await expect(hashFilePasswords(client, stop.signal)).rejects.toMatchObject({
    name: 'AbortError',
  })
  expect(updateMany).toHaveBeenCalledOnce()
})
