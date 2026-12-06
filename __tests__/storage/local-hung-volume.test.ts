import { Readable, Writable } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const fs = vi.hoisted(() => ({
  hang: false,
  hangWrites: false,
  slowWrites: 0,
  mkdirs: 0,
}))
vi.mock('fs/promises', async (original) => {
  const real = await original<typeof import('fs/promises')>()
  return {
    ...real,
    mkdir: (...args: Parameters<typeof real.mkdir>) => {
      fs.mkdirs++
      return fs.hang ? new Promise(() => {}) : real.mkdir(...args)
    },
    chmod: (...args: Parameters<typeof real.chmod>) =>
      fs.hangWrites || fs.slowWrites ? Promise.resolve() : real.chmod(...args),
  }
})
vi.mock('fs', async (original) => {
  const real = await original<typeof import('fs')>()
  return {
    ...real,
    createWriteStream: (...args: Parameters<typeof real.createWriteStream>) =>
      fs.slowWrites
        ? // A write a slow volume answers late, ignoring destroy until then.
          new Writable({
            write(_chunk, _encoding, callback) {
              setTimeout(callback, fs.slowWrites)
            },
            destroy(error, callback) {
              setTimeout(() => callback(error), fs.slowWrites)
            },
          })
        : fs.hangWrites
          ? // A write the volume never answers, like a WriteStream on a dead
            // mount: it ignores destroy until the write returns.
            new Writable({
              write() {},
              destroy() {},
            })
          : real.createWriteStream(...args),
  }
})

describe('local data export ZIPs on a volume that stops answering', () => {
  beforeEach(() => {
    // Each test starts on a volume with nothing outstanding.
    const state = globalThis as unknown as Record<symbol, { count: number }>
    const abandoned = state[Symbol.for('flare.storage.local-abandoned-writes')]
    if (abandoned) abandoned.count = 0
  })

  it('stop waiting when the export is cancelled', async () => {
    const { LocalStorageProvider } =
      await import('@/lib/storage/providers/local')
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
    fs.hang = false
  })

  it('stop waiting on a write that never returns once cancelled', async () => {
    const { LocalStorageProvider } =
      await import('@/lib/storage/providers/local')
    fs.hangWrites = true
    try {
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
    } finally {
      fs.hangWrites = false
    }
  })

  it('wait for a write that is not an export, so cleanup never runs first', async () => {
    const { LocalStorageProvider } =
      await import('@/lib/storage/providers/local')
    fs.hangWrites = true
    try {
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
    } finally {
      fs.hangWrites = false
    }
  })

  it('refuse another export while one write the volume never answered is outstanding', async () => {
    const { LocalStorageProvider } =
      await import('@/lib/storage/providers/local')
    fs.hangWrites = true
    try {
      const cancel = new AbortController()
      const first = new LocalStorageProvider().uploadStream(
        Readable.from([Buffer.from('zip')]),
        'uploads/.exports/export-1-run-3.zip',
        'application/zip',
        cancel.signal
      )
      await new Promise((resolve) => setTimeout(resolve, 20))
      cancel.abort(new Error('cancelled'))
      await expect(first).rejects.toThrow('cancelled')
      await expect(
        new LocalStorageProvider().uploadStream(
          Readable.from([Buffer.from('zip')]),
          'uploads/.exports/export-2-run-1.zip',
          'application/zip',
          new AbortController().signal
        )
      ).rejects.toThrow('has not answered an earlier request')
    } finally {
      fs.hangWrites = false
    }
  })

  it('let the next export through once a cancelled write on a slow volume settles', async () => {
    const { LocalStorageProvider } =
      await import('@/lib/storage/providers/local')
    fs.slowWrites = 300
    const cancel = new AbortController()
    const first = new LocalStorageProvider().uploadStream(
      Readable.from([Buffer.from('zip')]),
      'uploads/.exports/export-3-run-1.zip',
      'application/zip',
      cancel.signal
    )
    await new Promise((resolve) => setTimeout(resolve, 20))
    cancel.abort(new Error('cancelled'))
    await expect(first).rejects.toThrow('cancelled')
    fs.slowWrites = 0
    const second = new LocalStorageProvider().uploadStream(
      Readable.from([Buffer.from('zip')]),
      'uploads/.exports/export-4-run-1.zip',
      'application/zip',
      new AbortController().signal
    )
    await expect(second).resolves.toEqual({ size: 3 })
    await import('node:fs/promises').then(({ rm }) =>
      rm('uploads/.exports/export-4-run-1.zip', { force: true })
    )
  })

  it('start nothing on the volume when cancelled while waiting on an earlier call', async () => {
    const { LocalStorageProvider } =
      await import('@/lib/storage/providers/local')
    const { countUntilSettled } = await import('@/lib/storage/unanswered')
    let answer = () => {}
    countUntilSettled(new Promise<void>((resolve) => (answer = resolve)))
    const cancel = new AbortController()
    const mkdirs = fs.mkdirs
    const upload = new LocalStorageProvider().uploadStream(
      Readable.from([Buffer.from('zip')]),
      'uploads/.exports/export-5-run-1.zip',
      'application/zip',
      cancel.signal
    )
    await new Promise((resolve) => setTimeout(resolve, 20))
    cancel.abort(new Error('cancelled'))
    answer()
    await expect(upload).rejects.toThrow('cancelled')
    expect(fs.mkdirs).toBe(mkdirs)
  })
})
