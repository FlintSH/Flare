import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { crc32 } from 'node:zlib'
import sharp from 'sharp'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import {
  resizedThumbnail,
  thumbnailState,
  thumbnailWidth,
} from '@/lib/files/thumbnail'

import { animation, asAnimatedPng, solid } from './thumbnail-images'

const mocks = vi.hoisted(() => ({
  getFileStream: vi.fn(),
  cores: 8,
  /** Set where storage is a folder on this machine. */
  folder: '',
}))
vi.mock('@/lib/storage', () => ({
  getStorageProvider: async () => ({
    getFileStream: mocks.getFileStream,
    ...(mocks.folder && {
      localPath: (path: string) => join(mocks.folder, path),
      getFileSize: async (path: string) =>
        statSync(join(mocks.folder, path)).size,
    }),
  }),
}))
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  availableParallelism: () => mocks.cores,
}))
// The saved thumbnails table, kept in memory.
const table = vi.hoisted(() => ({
  rows: new Map<string, { path: string; image: Uint8Array }>(),
  down: false,
}))
vi.mock('@/lib/database/prisma', () => {
  type Where = { fileId_width: { fileId: string; width: number } }
  const at = ({ fileId_width: { fileId, width } }: Where) => {
    if (table.down) throw new Error('Database unavailable')
    return `${fileId}:${width}`
  }
  return {
    prisma: {
      thumbnail: {
        findUnique: async ({ where }: { where: Where & { path: string } }) => {
          const row = table.rows.get(at(where))
          return row?.path === where.path ? row : null
        },
        upsert: async (call: {
          where: Where
          update: { path: string; image: Uint8Array }
        }) => void table.rows.set(at(call.where), call.update),
      },
    },
  }
})

const MiB = 1024 ** 2
/** The copies the module keeps for the whole process. */
const kept = () => thumbnailState

/** What storage holds, by path. */
const stored = new Map<string, Buffer>()
function file(name: string, bytes?: Buffer, size = 1) {
  const path = `uploads/owner/${name}`
  if (bytes) stored.set(path, bytes)
  return { id: name, path, size }
}
const describeImage = async (bytes: Buffer | null) => {
  expect(bytes).toBeInstanceOf(Buffer)
  const { format, width, height } = await sharp(bytes!).metadata()
  return { format, width, height }
}

const images = {} as Record<
  | 'png'
  | 'jpeg'
  | 'webp'
  | 'avif'
  | 'turned'
  | 'gif'
  | 'oneFrameGif'
  | 'animatedWebp'
  | 'animatedPng'
  | 'svg'
  | 'garbage',
  Buffer
>
beforeAll(async () => {
  images.png = await solid(1200, 300).png().toBuffer()
  images.jpeg = await solid(900, 600).jpeg().toBuffer()
  images.webp = await solid(800, 400).webp().toBuffer()
  images.avif = await solid(800, 400).avif().toBuffer()
  // Stored 1200 wide and 600 tall, and shown turned a quarter: 600 by 1200.
  images.turned = await solid(1200, 600)
    .jpeg()
    .withMetadata({ orientation: 6 })
    .toBuffer()
  images.gif = await (await animation()).gif().toBuffer()
  images.oneFrameGif = await solid(300, 200).gif().toBuffer()
  images.animatedWebp = await (await animation()).webp().toBuffer()
  images.animatedPng = asAnimatedPng(images.png)
  images.svg = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="480" fill="red"/></svg>'
  )
  images.garbage = Buffer.from('This is a text file named photo.png.')
})

beforeEach(() => {
  const state = kept()
  state.cached.clear()
  state.bytes = 0
  state.making.clear()
  state.running = 0
  state.waiting.length = 0
  stored.clear()
  table.rows.clear()
  table.down = false
  mocks.cores = 8
  mocks.getFileStream.mockReset().mockImplementation(async (path: string) => {
    const bytes = stored.get(path)
    if (!bytes)
      throw Object.assign(new Error('No such object'), { code: 'ENOENT' })
    return Readable.from([bytes])
  })
})

describe('the width a thumbnail request asks for', () => {
  it.each([
    ['1', 256],
    ['256', 256],
    ['257', 384],
    ['1920', 1920],
    // Wider than every copy.
    ['1921', 1920],
  ])('answers %s with the first width that is at least as wide', (w, width) => {
    expect(thumbnailWidth(w)).toBe(width)
  })

  it.each(['', '0', '1.5', ' 384', '384px', '1000000'])(
    'rejects %j, which is not a positive whole number',
    (w) => {
      expect(thumbnailWidth(w)).toBeNull()
    }
  )
})

describe('a resized copy of a stored image', () => {
  it('makes a wide PNG a WebP no wider than asked, keeping its shape', async () => {
    const copy = await resizedThumbnail(file('wide.png', images.png), 384)
    expect(await describeImage(copy)).toEqual({
      format: 'webp',
      width: 384,
      height: 96,
    })
    expect(copy!.length).toBeLessThan(images.png.length)
  })

  it.each([
    ['a JPEG', 'jpeg', 256, { width: 256, height: 171 }],
    ['a still WebP', 'webp', 640, { width: 640, height: 320 }],
    ['an AVIF', 'avif', 384, { width: 384, height: 192 }],
  ] as const)('makes %s a WebP', async (_case, image, width, size) => {
    const copy = await resizedThumbnail(file(image, images[image]), width)
    expect(await describeImage(copy)).toEqual({ format: 'webp', ...size })
  })

  it.each([1920, 1080, 828] as const)(
    'never makes a 800 pixel image wider when asked for %i',
    async (width) => {
      const copy = await resizedThumbnail(
        file('small.webp', images.webp),
        width
      )
      expect(await describeImage(copy)).toEqual({
        format: 'webp',
        width: 800,
        height: 400,
      })
    }
  )

  it('turns a photo the way its EXIF orientation shows it before resizing', async () => {
    const copy = await resizedThumbnail(file('turned.jpg', images.turned), 256)
    // The width asked for is the width as shown, and no orientation is left
    // for a browser to apply a second time.
    expect(await describeImage(copy)).toEqual({
      format: 'webp',
      width: 256,
      height: 512,
    })
    expect((await sharp(copy!).metadata()).orientation).toBeUndefined()
    const whole = await resizedThumbnail(file('turned.jpg'), 1920)
    expect(await describeImage(whole)).toMatchObject({
      width: 600,
      height: 1200,
    })
  })

  it('leaves the location and other EXIF data out of the copy', async () => {
    const tagged = await solid(900, 600)
      .jpeg()
      .withExif({
        IFD0: { Artist: 'canary-photographer' },
        IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '37/1 46/1 30/1' },
      })
      .toBuffer()
    expect((await sharp(tagged).metadata()).exif?.toString('latin1')).toContain(
      'canary-photographer'
    )
    const copy = await resizedThumbnail(file('tagged.jpg', tagged), 256)
    expect(copy!.toString('latin1')).not.toContain('canary-photographer')
    expect((await sharp(copy!).metadata()).exif).toBeUndefined()
  })

  it.each([
    ['an SVG', 'svg'],
    ['an animated GIF', 'gif'],
    ['a GIF of one frame', 'oneFrameGif'],
    ['an animated WebP', 'animatedWebp'],
    ['bytes that are no image', 'garbage'],
  ] as const)('answers null for %s, and remembers it', async (_case, image) => {
    // Whatever type the uploader claimed, the bytes decide.
    const original = file('photo.png', images[image])
    expect(await resizedThumbnail(original, 384)).toBeNull()
    expect(await resizedThumbnail(original, 384)).toBeNull()
    expect(mocks.getFileStream).toHaveBeenCalledOnce()
  })

  it('answers null for an animated PNG, which would lose its frames', async () => {
    // The image library reads it as a still PNG, so it could be resized.
    expect(await sharp(images.animatedPng).metadata()).toMatchObject({
      format: 'png',
      width: 1200,
      height: 300,
    })
    const original = file('animation.png', images.animatedPng)
    expect(await resizedThumbnail(original, 384)).toBeNull()
    expect(await resizedThumbnail(original, 384)).toBeNull()
    expect(mocks.getFileStream).toHaveBeenCalledOnce()
  })

  it('answers null for a file over 32 MiB without reading it', async () => {
    // `size` is in megabytes.
    const large = file('large.png', images.png, 32.01)
    expect(await resizedThumbnail(large, 384)).toBeNull()
    expect(mocks.getFileStream).not.toHaveBeenCalled()
    // A file of exactly the limit is still resized.
    expect(
      await describeImage(
        await resizedThumbnail(file('limit.png', images.png, 32), 384)
      )
    ).toMatchObject({ format: 'webp', width: 384 })
  })

  it('stops reading a file that turns out larger than its recorded size', async () => {
    const chunk = Buffer.alloc(MiB)
    const stream = Readable.from(Array.from({ length: 40 }, () => chunk))
    mocks.getFileStream.mockResolvedValue(stream)
    const longer = file('longer.png', undefined, 1)
    expect(await resizedThumbnail(longer, 384)).toBeNull()
    expect(stream.destroyed).toBe(true)
    // It is remembered, so the next request doesn't read 32 MiB again.
    expect(await resizedThumbnail(longer, 384)).toBeNull()
    expect(mocks.getFileStream).toHaveBeenCalledOnce()
  })

  it('reads storage once, then answers the copy it kept', async () => {
    const original = file('wide.png', images.png)
    const first = await resizedThumbnail(original, 384)
    const second = await resizedThumbnail(original, 384)
    expect(second).toBe(first)
    expect(mocks.getFileStream).toHaveBeenCalledExactlyOnceWith(
      original.path,
      undefined,
      expect.any(AbortSignal)
    )
  })

  it('reads storage once for requests that arrive together', async () => {
    const original = file('wide.png', images.png)
    const copies = await Promise.all([
      resizedThumbnail(original, 384),
      resizedThumbnail(original, 384),
      resizedThumbnail(original, 384),
    ])
    expect(await describeImage(copies[0])).toMatchObject({ width: 384 })
    expect(copies[1]).toBe(copies[0])
    expect(copies[2]).toBe(copies[0])
    expect(mocks.getFileStream).toHaveBeenCalledOnce()
    // Nothing stays marked as being made.
    expect(kept().making.size).toBe(0)
  })

  it('keeps a copy for each width, file and stored path', async () => {
    const original = file('wide.png', images.png)
    const small = await resizedThumbnail(original, 256)
    const medium = await resizedThumbnail(original, 640)
    expect(await describeImage(small)).toMatchObject({ width: 256 })
    expect(await describeImage(medium)).toMatchObject({ width: 640 })
    stored.set('uploads/owner/moved.png', images.jpeg)
    const other = await resizedThumbnail(
      { ...original, path: 'uploads/owner/moved.png' },
      256
    )
    expect(await describeImage(other)).toMatchObject({ height: 171 })
    await resizedThumbnail(file('other.png', images.png), 256)
    expect(mocks.getFileStream).toHaveBeenCalledTimes(4)
  })

  it('answers null when storage fails, and tries again on the next request', async () => {
    const original = file('wide.png', images.png)
    mocks.getFileStream.mockRejectedValueOnce(new Error('Storage unavailable'))
    expect(await resizedThumbnail(original, 384)).toBeNull()
    expect(await describeImage(await resizedThumbnail(original, 384))).toEqual({
      format: 'webp',
      width: 384,
      height: 96,
    })
    expect(mocks.getFileStream).toHaveBeenCalledTimes(2)
  })

  it('tries again after a read that failed part of the way through', async () => {
    const original = file('wide.png', images.png)
    mocks.getFileStream.mockResolvedValueOnce(
      Readable.from(
        (async function* () {
          yield images.png.subarray(0, 100)
          throw new Error('Connection reset')
        })()
      )
    )
    expect(await resizedThumbnail(original, 384)).toBeNull()
    expect(
      await describeImage(await resizedThumbnail(original, 384))
    ).toMatchObject({ format: 'webp', width: 384 })
    expect(mocks.getFileStream).toHaveBeenCalledTimes(2)
  })

  it('answers every waiting request when storage fails, and none of them is remembered', async () => {
    const original = file('wide.png', images.png)
    mocks.getFileStream.mockRejectedValueOnce(new Error('Storage unavailable'))
    expect(
      await Promise.all([
        resizedThumbnail(original, 384),
        resizedThumbnail(original, 384),
      ])
    ).toEqual([null, null])
    expect(mocks.getFileStream).toHaveBeenCalledOnce()
    expect(await resizedThumbnail(original, 384)).not.toBeNull()
  })
})

describe('a copy of an image on local storage', () => {
  let folder = ''
  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), 'flare-thumbnail-'))
  })
  beforeEach(() => {
    mocks.folder = folder
    return () => {
      mocks.folder = ''
    }
  })
  afterAll(() => rmSync(folder, { recursive: true, force: true }))
  const put = (name: string, bytes: Buffer) => {
    writeFileSync(join(folder, name), bytes)
    return { id: name, path: name, size: 1 }
  }

  it('is made without reading the image into the server', async () => {
    const copy = await resizedThumbnail(put('wide.png', images.png), 384)
    expect(await describeImage(copy)).toMatchObject({ width: 384, height: 96 })
    expect(mocks.getFileStream).not.toHaveBeenCalled()
  })

  it('is tried again after storage could not give the file', async () => {
    const late = { id: 'late.png', path: 'late.png', size: 1 }
    expect(await resizedThumbnail(late, 384)).toBeNull()
    put('late.png', images.png)
    expect(await resizedThumbnail(late, 384)).not.toBeNull()
  })

  it('is tried again after the file could not be read to its end', async () => {
    const original = put('cut.png', images.png.subarray(0, 200))
    mocks.getFileStream.mockRejectedValueOnce(new Error('Input/output error'))
    expect(await resizedThumbnail(original, 384)).toBeNull()
    put('cut.png', images.png)
    expect(await resizedThumbnail(original, 384)).not.toBeNull()
  })

  it('is not tried again for a broken image', async () => {
    const original = put('broken.png', images.png.subarray(0, 200))
    stored.set('broken.png', images.png.subarray(0, 200))
    expect(await resizedThumbnail(original, 384)).toBeNull()
    expect(await resizedThumbnail(original, 384)).toBeNull()
    expect(mocks.getFileStream).toHaveBeenCalledOnce()
  })

  it.each(['gif', 'svg', 'garbage', 'animatedPng', 'animatedWebp'] as const)(
    'answers null for %s bytes under a PNG name',
    async (kind) => {
      const original = put(`${kind}.png`, images[kind])
      expect(await resizedThumbnail(original, 384)).toBeNull()
    }
  )

  it('answers null for a file that is over 32 MiB whatever its record says', async () => {
    const padded = Buffer.concat([images.png, Buffer.alloc(32 * MiB)])
    const large = put('padded.png', padded)
    expect(await resizedThumbnail(large, 384)).toBeNull()
  })

  it('finds the type of a PNG behind a large block of metadata', async () => {
    const body = Buffer.concat([
      Buffer.from('tEXtComment\0'),
      Buffer.alloc(100_000, 'a'),
    ])
    const chunk = Buffer.alloc(body.length + 8)
    chunk.writeUInt32BE(body.length - 4, 0)
    body.copy(chunk, 4)
    chunk.writeUInt32BE(crc32(body), body.length + 4)
    const [start, rest] = [images.png.subarray(0, 33), images.png.subarray(33)]
    const original = put('commented.png', Buffer.concat([start, chunk, rest]))
    expect(await resizedThumbnail(original, 384)).not.toBeNull()
  })

  it('opens the named file when the name has brackets', async () => {
    // The image library reads "photo[n=1]" as an option for "photo".
    put('photo', await solid(1200, 300, '#ff0000').png().toBuffer())
    stored.set('photo[n=1]', images.png)
    const copy = await resizedThumbnail(put('photo[n=1]', images.png), 256)
    const [red, , blue] = await sharp(copy!).raw().toBuffer()
    expect(blue).toBeGreaterThan(red!)
  })
})

describe('how much resizing runs at once', () => {
  /** Storage that answers each read only when the test lets it. */
  function heldStorage() {
    const release: (() => void)[] = []
    mocks.getFileStream.mockImplementation(
      (path: string) =>
        new Promise((resolve) => {
          release.push(() => resolve(Readable.from([stored.get(path)!])))
        })
    )
    return release
  }
  const six = () =>
    Array.from({ length: 6 }, (_, index) =>
      resizedThumbnail(file(`photo-${index}.png`, images.png), 256)
    )

  it('resizes three images at a time and starts the next as each one finishes', async () => {
    const release = heldStorage()
    const copies = six()
    await nextTurn()
    expect(mocks.getFileStream).toHaveBeenCalledTimes(3)
    release[0]()
    await copies[0]
    await nextTurn()
    expect(mocks.getFileStream).toHaveBeenCalledTimes(4)
    release[1]()
    release[2]()
    await Promise.all([copies[1], copies[2]])
    await nextTurn()
    expect(mocks.getFileStream).toHaveBeenCalledTimes(6)
    release.slice(3).forEach((next) => next())
    for (const copy of await Promise.all(copies))
      expect(await describeImage(copy)).toMatchObject({ width: 256 })
    expect(kept().running).toBe(0)
    expect(kept().waiting).toHaveLength(0)
  })

  it.each([
    [1, 1],
    [2, 1],
    [3, 2],
    [4, 3],
    [64, 3],
  ])(
    'leaves a thread free: with %i available it resizes %i at a time',
    async (cores, atOnce) => {
      mocks.cores = cores
      const release = heldStorage()
      const copies = six()
      await nextTurn()
      expect(mocks.getFileStream).toHaveBeenCalledTimes(atOnce)
      // Finish them in order; each release lets the next one start.
      for (let index = 0; index < copies.length; index++) {
        while (release.length <= index) await nextTurn()
        release[index]()
        await copies[index]
      }
      expect(kept().running).toBe(0)
    }
  )

  it('frees its place when a resize fails', async () => {
    mocks.cores = 2
    mocks.getFileStream
      .mockRejectedValueOnce(new Error('Storage unavailable'))
      .mockRejectedValueOnce(new Error('Storage unavailable'))
    const copies = await Promise.all([
      resizedThumbnail(file('a.png', images.png), 256),
      resizedThumbnail(file('b.png', images.png), 256),
      resizedThumbnail(file('c.png', images.png), 256),
    ])
    expect(copies.slice(0, 2)).toEqual([null, null])
    expect(await describeImage(copies[2])).toMatchObject({ width: 256 })
    expect(kept().running).toBe(0)
  })
})

describe('requests that stop waiting', () => {
  /** A request the browser gave up on. */
  const gaveUp = () => AbortSignal.abort()

  it('does not read or resize what every requester has given up on, and forgets it', async () => {
    const original = file('scrolled-past.png', images.png)
    expect(await resizedThumbnail(original, 256, gaveUp())).toBeNull()
    expect(mocks.getFileStream).not.toHaveBeenCalled()
    expect(kept().cached.size).toBe(0)

    // The next request for it is answered normally.
    expect(
      await describeImage(await resizedThumbnail(original, 256))
    ).toMatchObject({ format: 'webp', width: 256 })
  })

  it('does not make a live request inherit an abandoned wide resize', async () => {
    // Wide copies skip the lookup for a saved thumbnail.
    const original = file('wide.png', images.png)
    const cancelled = resizedThumbnail(original, 1080, gaveUp())
    const wanted = resizedThumbnail(original, 1080)
    await cancelled
    expect(await describeImage(await wanted)).toMatchObject({ width: 1080 })
    expect(mocks.getFileStream).toHaveBeenCalledOnce()
    expect(kept().making.size).toBe(0)
  })

  /**
   * Fills every resize slot with a read the test releases, so later requests
   * wait. Reads after those three answer at once.
   */
  function busySlots() {
    const release: (() => void)[] = []
    mocks.getFileStream.mockImplementation((path: string) => {
      const answer = () => Readable.from([stored.get(path)!])
      if (release.length === 3) return Promise.resolve(answer())
      return new Promise((resolve) => release.push(() => resolve(answer())))
    })
    const busy = Array.from({ length: 3 }, (_, index) =>
      resizedThumbnail(file(`busy-${index}.png`, images.png), 256)
    )
    return async () => {
      // The three reads start a moment after they are asked for.
      await vi.waitFor(() => expect(release).toHaveLength(3))
      release.forEach((next) => next())
      await Promise.all(busy)
    }
  }

  it('skips a waiting resize once its only requester has given up', async () => {
    const finish = busySlots()
    const leaving = new AbortController()
    const copy = resizedThumbnail(
      file('scrolled-away.png', images.png),
      256,
      leaving.signal
    )
    await nextTurn()
    leaving.abort()
    await finish()
    expect(await copy).toBeNull()
    // Three reads for the busy slots, none for the one nobody waited for.
    expect(mocks.getFileStream).toHaveBeenCalledTimes(3)
    expect(
      kept().cached.has('scrolled-away.png:uploads/owner/scrolled-away.png:256')
    ).toBe(false)
  })

  it('keeps queue space for a live preview when cancelled requests arrive first', async () => {
    const finish = busySlots()
    const cancelled = Array.from({ length: 256 }, (_, index) =>
      resizedThumbnail(file(`gone-${index}.png`, images.png), 256, gaveUp())
    )
    const wanted = resizedThumbnail(file('visible.png', images.png), 256)
    await nextTurn()
    const waiting = kept().waiting.length
    await finish()
    expect(await Promise.all(cancelled)).toEqual(Array(256).fill(null))
    expect(waiting).toBe(1)
    expect(await describeImage(await wanted)).toMatchObject({ width: 256 })
    expect(mocks.getFileStream).toHaveBeenCalledTimes(4)
  })

  it('releases a queued resize when its last reader leaves and shares a fresh request', async () => {
    const finish = busySlots()
    const original = file('returning.png', images.png)
    const first = new AbortController()
    const last = new AbortController()
    const one = resizedThumbnail(original, 256, first.signal)
    await nextTurn()
    const two = resizedThumbnail(original, 256, last.signal)
    first.abort()
    expect(kept().waiting).toHaveLength(1)
    last.abort()
    const left = kept().waiting.length
    const fresh = resizedThumbnail(original, 256)
    await nextTurn()
    const shared = resizedThumbnail(original, 256)
    await finish()
    expect(left).toBe(0)
    expect(await Promise.all([one, two])).toEqual([null, null])
    expect(await describeImage(await fresh)).toMatchObject({ width: 256 })
    expect(await shared).toBe(await fresh)
    expect(mocks.getFileStream).toHaveBeenCalledTimes(4)
    expect(kept().making.size).toBe(0)
    expect(kept().running).toBe(0)
  })

  it('still makes a waiting copy while anyone waits for it', async () => {
    const finish = busySlots()
    const original = file('still-wanted.png', images.png)
    const first = resizedThumbnail(original, 256, gaveUp())
    const second = resizedThumbnail(original, 256, new AbortController().signal)
    await finish()
    expect(await describeImage(await second)).toMatchObject({ width: 256 })
    expect(await first).toBe(await second)
    expect(mocks.getFileStream).toHaveBeenCalledTimes(4)
  })

  it('counts a requester without a signal as always waiting', async () => {
    const finish = busySlots()
    const original = file('no-signal.png', images.png)
    const first = resizedThumbnail(original, 256, gaveUp())
    const second = resizedThumbnail(original, 256)
    await finish()
    expect(await describeImage(await first)).toMatchObject({ width: 256 })
    expect(await second).toBe(await first)
  })

  it('stops reading storage that stalls, answers null and tries again next time', async () => {
    const deadline = new AbortController()
    const timeout = vi
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValue(deadline.signal)
    const original = file('stalled.png', images.png)
    // The headers arrived; the body never does.
    const stalled = new Readable({ read() {} })
    mocks.getFileStream.mockResolvedValueOnce(stalled)
    const copy = resizedThumbnail(original, 256)
    await nextTurn()
    expect(timeout).toHaveBeenCalledExactlyOnceWith(20_000)
    deadline.abort(new Error('Timed out'))
    expect(await copy).toBeNull()
    expect(stalled.destroyed).toBe(true)
    expect(kept().cached.size).toBe(0)
    expect(kept().running).toBe(0)

    timeout.mockRestore()
    expect(
      await describeImage(await resizedThumbnail(original, 256))
    ).toMatchObject({ width: 256 })
  })

  it('answers null at once when too many resizes already wait', async () => {
    const state = kept()
    // Every slot is busy and the queue is full.
    state.running = 3
    state.waiting.push(...Array.from({ length: 256 }, () => () => {}))
    expect(
      await resizedThumbnail(file('flood.png', images.png), 256)
    ).toBeNull()
    expect(mocks.getFileStream).not.toHaveBeenCalled()
    expect(state.cached.size).toBe(0)
    expect(state.waiting).toHaveLength(256)
  })
})

describe('the copies kept in memory', () => {
  /** Fills the cache to its 64 MiB limit with a copy nothing asks for. */
  function fill() {
    const state = kept()
    const filler = Buffer.allocUnsafe(64 * MiB - state.bytes)
    state.cached.set('filler', filler)
    state.bytes += filler.length
  }

  it('drops the copy used longest ago once they pass 64 MiB', async () => {
    const first = file('first.png', images.png)
    await resizedThumbnail(first, 256)
    fill()
    // The same image again under another name: a copy of the same size.
    await resizedThumbnail(file('second.png', images.png), 256)
    expect(kept().cached.has('filler')).toBe(true)
    expect(kept().bytes).toBeLessThanOrEqual(64 * MiB)
    mocks.getFileStream.mockClear()
    await resizedThumbnail(file('second.png'), 256)
    expect(mocks.getFileStream).not.toHaveBeenCalled()
    // The first copy went, so without the saved one it is made again.
    table.rows.clear()
    await resizedThumbnail(first, 256)
    expect(mocks.getFileStream).toHaveBeenCalledExactlyOnceWith(
      first.path,
      undefined,
      expect.any(AbortSignal)
    )
  })

  it('keeps a copy that was asked for again over one that was not', async () => {
    const first = file('first.png', images.png)
    const copy = await resizedThumbnail(first, 256)
    fill()
    expect(await resizedThumbnail(first, 256)).toBe(copy)
    await resizedThumbnail(file('second.png', images.png), 256)
    expect(kept().cached.has('filler')).toBe(false)
    expect(kept().bytes).toBe(copy!.length * 2)
    mocks.getFileStream.mockClear()
    expect(await resizedThumbnail(first, 256)).toBe(copy)
    expect(mocks.getFileStream).not.toHaveBeenCalled()
  })

  it('counts what it remembers about images it cannot resize', async () => {
    await resizedThumbnail(file('drawing.svg', images.svg), 256)
    expect(kept().cached.size).toBe(1)
    expect(kept().bytes).toBeGreaterThan(0)
  })
})

describe('copies saved with their file', () => {
  /** Forgets what this process holds, as a restart does. */
  const restart = () => {
    kept().cached.clear()
    kept().bytes = 0
  }

  it('answers a copy made before a restart without reading the original', async () => {
    const original = file('wide.png', images.png)
    const before = await resizedThumbnail(original, 640)
    restart()
    expect(await resizedThumbnail(original, 640)).toEqual(before)
    expect(mocks.getFileStream).toHaveBeenCalledOnce()
    // It is in memory again.
    table.rows.clear()
    expect(await resizedThumbnail(original, 640)).toEqual(before)
    expect(mocks.getFileStream).toHaveBeenCalledOnce()
  })

  it('makes the copy again when the file has another path', async () => {
    await resizedThumbnail(file('wide.png', images.png), 256)
    restart()
    stored.set('uploads/owner/moved.png', images.jpeg)
    const moved = { id: 'wide.png', path: 'uploads/owner/moved.png', size: 1 }
    expect(
      await describeImage(await resizedThumbnail(moved, 256))
    ).toMatchObject({ height: 171 })
    expect([...table.rows.values()].map(({ path }) => path)).toEqual([
      moved.path,
    ])
  })

  it('saves no copy over 828 pixels, none over 256 KB, no video frame and no failure', async () => {
    await resizedThumbnail(file('wide.png', images.png), 1080)
    await resizedThumbnail(file('photo.png', images.gif), 256)
    await resizedThumbnail(file('clip.mp4'), 256, undefined, async () => {
      return images.webp
    })
    const noise = await sharp({
      create: {
        width: 828,
        height: 1600,
        channels: 3,
        background: 'gray',
        noise: { type: 'gaussian', mean: 128, sigma: 60 },
      },
    })
      .png()
      .toBuffer()
    const large = await resizedThumbnail(file('noise.png', noise), 828)
    expect(large!.length).toBeGreaterThan(256 * 1024)
    expect(table.rows.size).toBe(0)
  })

  it('makes copies as before while the database is away', async () => {
    table.down = true
    const copy = await resizedThumbnail(file('wide.png', images.png), 256)
    expect(await describeImage(copy)).toMatchObject({ width: 256 })
  })
})
