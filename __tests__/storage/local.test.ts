import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { describe, expect, it } from 'vitest'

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
