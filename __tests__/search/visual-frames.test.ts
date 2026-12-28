import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const storage = vi.hoisted(() => ({
  files: new Map<string, Buffer>(),
  failing: false,
}))
const stills = vi.hoisted(() => vi.fn())
const child = vi.hoisted(() => ({ script: '' }))
const decodedHere = vi.hoisted(() => vi.fn())

vi.mock('sharp', async (original) => {
  const { default: sharp } = await original<typeof import('sharp')>()
  const here = (...args: Parameters<typeof sharp>) => {
    decodedHere()
    return sharp(...args)
  }
  return { default: Object.assign(here, sharp) }
})
vi.mock('@/lib/runtime/child-scripts', () => ({
  childScriptPath: (script: string) =>
    child.script || join(process.cwd(), script),
}))
vi.mock('@/lib/storage', () => ({
  getStorageProvider: async () => ({
    getFileSize: async (path: string) => {
      if (storage.failing) throw new Error('connect ECONNREFUSED 10.0.0.5:9000')
      const bytes = storage.files.get(path)
      if (!bytes) throw new Error(`ENOENT: no such file, stat '${path}'`)
      return bytes.length
    },
    getFileStream: async (path: string) =>
      Readable.from([storage.files.get(path)!]),
  }),
}))
vi.mock('@/lib/files/video-poster', () => ({ videoStills: stills }))

const { DecoderLost, FRAME_SIZE, StorageUnavailable, framesFor } =
  await import('@/lib/search/visual/frames')
const sharp = (await import('sharp')).default

beforeEach(() => {
  storage.files.clear()
  storage.failing = false
  stills.mockReset()
  child.script = ''
})

describe('what visual search reads from a stored file', () => {
  it('reads an image as one square frame', async () => {
    storage.files.set(
      'a.png',
      await sharp({
        create: { width: 40, height: 20, channels: 3, background: '#f00' },
      })
        .png()
        .toBuffer()
    )
    const [frame] = await framesFor({ path: 'a.png', mimeType: 'image/png' })
    expect(frame).toHaveLength(FRAME_SIZE * FRAME_SIZE * 3)
  })

  it('cuts an image to its middle, turned upright, with transparency on white', async () => {
    // Red, clear, green and blue quarters from left to right, lying on their
    // side as a camera held upright saves them.
    const quarter = (background: string) =>
      sharp({ create: { width: 10, height: 20, channels: 4, background } })
        .png()
        .toBuffer()
    const row = await sharp({
      create: { width: 40, height: 20, channels: 4, background: '#0000' },
    })
      .composite([
        { input: await quarter('#f00'), left: 0, top: 0 },
        { input: await quarter('#0f0'), left: 20, top: 0 },
        { input: await quarter('#00f'), left: 30, top: 0 },
      ])
      .png()
      .toBuffer()
    storage.files.set(
      'turned.png',
      await sharp(row).rotate(270).withMetadata({ orientation: 6 }).toBuffer()
    )
    const [frame] = await framesFor({
      path: 'turned.png',
      mimeType: 'image/png',
    })
    const pixel = (x: number) => [
      ...frame.subarray(
        (112 * FRAME_SIZE + x) * 3,
        (112 * FRAME_SIZE + x) * 3 + 3
      ),
    ]
    expect(pixel(50)).toEqual([255, 255, 255])
    expect(pixel(170)).toEqual([0, 255, 0])
  })

  it('decodes an image in a process of its own, so one that takes all memory never ends the server', async () => {
    storage.files.set(
      'a.png',
      await sharp({
        create: { width: 40, height: 20, channels: 3, background: '#f00' },
      })
        .png()
        .toBuffer()
    )
    decodedHere.mockClear()
    await framesFor({ path: 'a.png', mimeType: 'image/png' })
    expect(decodedHere).not.toHaveBeenCalled()

    // The kernel ends the process that holds the most memory. Another image
    // may have caused it, so the file is tried again.
    const folder = mkdtempSync(join(tmpdir(), 'flare-visual-frames-'))
    child.script = join(folder, 'killed.mjs')
    writeFileSync(
      child.script,
      `process.on('message', () => process.kill(process.pid, 'SIGKILL'))
process.send({ ready: true })`
    )
    try {
      vi.resetModules()
      const fresh = await import('@/lib/search/visual/frames')
      await expect(
        fresh.framesFor({ path: 'a.png', mimeType: 'image/png' })
      ).rejects.toBeInstanceOf(fresh.DecoderLost)
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  it('says why an image has nothing to read', async () => {
    storage.files.set('text.jpg', Buffer.from('not an image'))
    await expect(
      framesFor({ path: 'text.jpg', mimeType: 'image/jpeg' })
    ).rejects.toThrow(/not an image visual search reads/)

    storage.files.set('doc.png', Buffer.from('%PDF-1.7\n%âãÏÓ\n1 0 obj'))
    await expect(
      framesFor({ path: 'doc.png', mimeType: 'image/png' })
    ).rejects.toThrow('Its contents are application/pdf')

    // The start of a real PNG, cut off.
    storage.files.set(
      'cut.png',
      (
        await sharp({
          create: { width: 40, height: 20, channels: 3, background: '#f00' },
        })
          .png()
          .toBuffer()
      ).subarray(0, 60)
    )
    await expect(
      framesFor({ path: 'cut.png', mimeType: 'image/png' })
    ).rejects.toThrow('The image could not be decoded')
  })

  it('treats storage errors as a reason to try again, without their details', async () => {
    storage.failing = true
    const failure = await framesFor({
      path: 'a.png',
      mimeType: 'image/png',
    }).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(StorageUnavailable)
    expect((failure as Error).message).toBe(
      'The file could not be read from storage'
    )

    // A file gone from storage is tried again too: storage may be the one
    // that's wrong.
    storage.failing = false
    await expect(
      framesFor({ path: 'missing.png', mimeType: 'image/png' })
    ).rejects.toBeInstanceOf(StorageUnavailable)
  })

  it('says when a video gives no frames', async () => {
    stills.mockResolvedValue([])
    await expect(
      framesFor({ path: 'clip.mp4', mimeType: 'video/mp4' })
    ).rejects.toThrow(/No frames could be taken from the video/)
  })
})
