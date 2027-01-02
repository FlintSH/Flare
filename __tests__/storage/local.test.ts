import { randomUUID } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rm,
  stat,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { LocalStorageProvider } from '@/lib/storage/providers/local'

import { runStorageProviderContract } from './provider-contract'

// Each setup gets an isolated temp working directory because LocalStorageProvider
// resolves paths against process.cwd().
runStorageProviderContract('local', async () => {
  const originalCwd = process.cwd()
  const dir = await mkdtemp(join(tmpdir(), 'flare-local-storage-'))
  process.chdir(dir)

  return {
    provider: new LocalStorageProvider(),
    prefix: 'uploads/contract',
    cleanup: async () => {
      process.chdir(originalCwd)
      await rm(dir, { recursive: true, force: true })
    },
  }
})

describe('local data export ZIPs', () => {
  it.skipIf(process.platform === 'win32')(
    'are readable only by the user Flare runs as',
    async () => {
      const originalCwd = process.cwd()
      const dir = await mkdtemp(join(tmpdir(), 'flare-local-exports-'))
      process.chdir(dir)
      try {
        const provider = new LocalStorageProvider()
        await provider.uploadStream(
          Readable.from([Buffer.from('zip')]),
          'uploads/.exports/export-1-run-1.zip',
          'application/zip'
        )
        await provider.uploadStream(
          Readable.from([Buffer.from('file')]),
          'uploads/owner/notes.txt',
          'text/plain'
        )
        const mode = async (path: string) =>
          (await stat(join(dir, path))).mode & 0o777
        expect(await mode('uploads/.exports')).toBe(0o700)
        expect(await mode('uploads/.exports/export-1-run-1.zip')).toBe(0o600)
        // Other uploads keep the usual modes.
        expect(await mode('uploads/owner/notes.txt')).not.toBe(0o600)
      } finally {
        process.chdir(originalCwd)
        await rm(dir, { recursive: true, force: true })
      }
    }
  )
})

describe('overwriting on a disk that takes part of a write', () => {
  const originalCwd = process.cwd()
  const path = 'uploads/owner/photo.bin'
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'flare-local-overwrite-'))
    process.chdir(dir)
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    process.chdir(originalCwd)
    await rm(dir, { recursive: true, force: true })
  })

  /** Has every write take at most this many bytes. */
  const overwriteWith = async (most: number) => {
    const provider = new LocalStorageProvider()
    await provider.uploadFile(Buffer.from('0123456789'), path, 'image/jpeg')
    const handle = await open(join(dir, path))
    const files = Object.getPrototypeOf(handle) as typeof handle
    await handle.close()
    const write = files.write as (
      bytes: Buffer,
      from: number,
      length: number,
      at: number
    ) => Promise<{ bytesWritten: number; buffer: Buffer }>
    vi.spyOn(files, 'write').mockImplementation(async function (
      this: typeof handle,
      ...[bytes, from, length, at]: unknown[]
    ) {
      const taken = Math.min(length as number, most)
      if (!taken) return { bytesWritten: 0, buffer: bytes }
      return write.call(
        this,
        bytes as Buffer,
        from as number,
        taken,
        at as number
      )
    } as never)
    return provider.overwrite(path, {
      edits: [{ at: 2, bytes: Buffer.from('abcde') }],
    })
  }

  it('writes the rest after it', async () => {
    await overwriteWith(2)
    expect(await readFile(join(dir, path), 'utf8')).toBe('01abcde789')
  })

  it('fails when it takes no more', async () => {
    await expect(overwriteWith(0)).rejects.toThrow('took no more bytes')
  })
})

describe('the folder of a deleted upload', () => {
  const originalCwd = process.cwd()
  const provider = new LocalStorageProvider()
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'flare-local-folders-'))
    process.chdir(dir)
  })
  afterEach(async () => {
    process.chdir(originalCwd)
    await rm(dir, { recursive: true, force: true })
  })

  const upload = async (path: string) => {
    await provider.uploadFile(Buffer.from('bytes'), path, 'text/plain')
    return path
  }

  it('goes with its file, and the account’s folder stays', async () => {
    await provider.deleteFile(await upload(`uploads/u1/${randomUUID()}/a.txt`))
    expect(await readdir('uploads/u1')).toEqual([])
  })

  it('stays while it holds anything else', async () => {
    const folder = `uploads/u1/${randomUUID()}`
    const path = await upload(`${folder}/a.txt`)
    await upload(`${folder}/a.txt.${randomUUID()}.tmp`)
    await mkdir(`${folder}/empty`)
    await provider.deleteFile(path)
    expect(await readdir(folder)).toHaveLength(2)
  })

  it.each([
    'uploads/a.txt',
    'uploads/u1/a.txt',
    'uploads/avatars/a.jpg',
    'uploads/favicons/1.png',
    'uploads/.exports/a.zip',
    'uploads/.flare-health/probe.txt',
  ])('stays when other files share it: %s', async (path) => {
    await provider.deleteFile(await upload(path))
    expect(await readdir(join(path, '..'))).toEqual([])
  })

  it('never gets in the way of the account’s other uploads', async () => {
    let failed = 0
    await Promise.all(
      Array.from({ length: 16 }, async () => {
        for (let i = 0; i < 40; i++) {
          const path = `uploads/u1/${randomUUID()}/a.txt`
          await upload(path).then(
            () => provider.deleteFile(path),
            () => failed++
          )
        }
      })
    )
    expect(failed).toBe(0)
    expect(await readdir('uploads/u1')).toEqual([])
  })
})
