import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { LocalStorageProvider } from '@/lib/storage/providers/local'

const fs = vi.hoisted(() => ({ hang: false, hangWrites: false }))
vi.mock('fs/promises', async (original) => {
  const real = await original<typeof import('fs/promises')>()
  return {
    ...real,
    mkdir: (...args: Parameters<typeof real.mkdir>) =>
      fs.hang ? new Promise(() => {}) : real.mkdir(...args),
    chmod: (...args: Parameters<typeof real.chmod>) =>
      fs.hangWrites ? Promise.resolve() : real.chmod(...args),
  }
})
vi.mock('fs', async (original) => {
  const real = await original<typeof import('fs')>()
  return {
    ...real,
    createWriteStream: (...args: Parameters<typeof real.createWriteStream>) =>
      fs.hangWrites
        ? // A write the volume never answers, like a WriteStream on a dead
          // mount: it ignores destroy until the write returns.
          new Writable({ write() {}, destroy() {} })
        : real.createWriteStream(...args),
  }
})

describe('local data export ZIPs on a volume that stops answering', () => {
  const originalCwd = process.cwd()
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'flare-hung-volume-'))
    process.chdir(dir)
  })
  afterEach(async () => {
    fs.hang = false
    fs.hangWrites = false
    process.chdir(originalCwd)
    await rm(dir, { recursive: true, force: true })
  })

  it('stop waiting when the export is cancelled', async () => {
    fs.hang = true
    const cancel = new AbortController()
    const upload = new LocalStorageProvider().uploadStream(
      Readable.from([Buffer.from('zip')]),
      'uploads/.exports/export-1-run-1.zip',
      'application/zip',
      cancel.signal
    )
    cancel.abort(new Error('cancelled'))
    await expect(upload).rejects.toThrow('cancelled')
  })

  it('stop waiting on a write that never returns once cancelled', async () => {
    fs.hangWrites = true
    const cancel = new AbortController()
    const upload = new LocalStorageProvider().uploadStream(
      Readable.from([Buffer.from('zip')]),
      'uploads/.exports/export-1-run-2.zip',
      'application/zip',
      cancel.signal
    )
    await new Promise((resolve) => setTimeout(resolve, 20))
    cancel.abort(new Error('cancelled'))
    await expect(upload).rejects.toThrow('cancelled')
  })

  it('wait for a write that is not an export, so cleanup never runs first', async () => {
    fs.hangWrites = true
    const cancel = new AbortController()
    let settled = false
    void new LocalStorageProvider()
      .uploadStream(
        Readable.from([Buffer.from('bytes')]),
        'uploads/owner/extracted.txt',
        'text/plain',
        cancel.signal
      )
      .catch(() => {})
      .finally(() => {
        settled = true
      })
    await new Promise((resolve) => setTimeout(resolve, 20))
    cancel.abort(new Error('cancelled'))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(settled).toBe(false)
  })
})
