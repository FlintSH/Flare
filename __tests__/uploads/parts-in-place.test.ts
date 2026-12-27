import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  LocalStorageProvider,
  removeAbandonedParts,
} from '@/lib/storage/providers/local'

/** What happens right after the provider's next listings of a folder. */
const listed = vi.hoisted(() => [] as (() => Promise<unknown>)[])
const unreadable = vi.hoisted(() => new Set<string>())
vi.mock('fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return {
    ...fs,
    stat: async (path: string) => {
      if (unreadable.has(path))
        throw Object.assign(new Error('Disk unavailable'), { code: 'EIO' })
      return fs.stat(path)
    },
    readdir: async (folder: string) => {
      const names = await fs.readdir(folder)
      await listed.shift()?.()
      return names
    },
  }
})

const path = 'uploads/u1/k1/video.bin'
const provider = new LocalStorageProvider()
const [one, two, three] = [
  Buffer.alloc(5000, 'a'),
  Buffer.alloc(5000, 'b'),
  Buffer.alloc(1200, 'c'),
]
const whole = Buffer.concat([one, two, three])

let previous = ''
let root = ''
let uploadId = ''
let folder = ''

beforeEach(async () => {
  previous = process.cwd()
  root = await mkdtemp(join(tmpdir(), 'flare-in-place-'))
  process.chdir(root)
  uploadId = await provider.initializeMultipartUpload(path, 'video/mp4')
  folder = join(root, 'uploads/.parts', uploadId)
})
afterEach(async () => {
  listed.length = 0
  unreadable.clear()
  process.chdir(previous)
  await rm(root, { recursive: true, force: true })
})

async function* pieces(data: Buffer, wait?: Promise<unknown>) {
  yield data.subarray(0, 700)
  await wait
  yield data.subarray(700)
}
/** Sends a part the way the route does, with the size its request declares. */
const send = (
  part: number,
  data: Buffer,
  { wait, length = data.length, partSize = one.length }: SendOptions = {}
) =>
  provider.uploadPartStream(
    path,
    uploadId,
    part,
    pieces(data, wait),
    1 << 20,
    undefined,
    { length, partSize, totalSize: whole.length }
  )
interface SendOptions {
  wait?: Promise<unknown>
  length?: number
  partSize?: number
}
const finish = (...parts: number[]) =>
  provider.completeMultipartUpload(
    path,
    uploadId,
    parts.map((PartNumber) => ({ PartNumber, ETag: 'any' }))
  )
const stored = () => readFile(join(root, path))
/** Whether the finished file is the one the parts were written into. */
async function movedFrom(before: { ino: number }) {
  return (await stat(join(root, path))).ino === before.ino
}

describe('parts of a local upload', () => {
  it('are written into the finished file, which then only moves', async () => {
    const file = await stat(join(folder, 'file'))
    await send(2, two)
    await Promise.all([send(3, three), send(1, one)])
    const names = await readdir(folder)
    expect(names.filter((name) => name.startsWith('part-'))).toEqual([])
    expect(await provider.listUploadedParts(path, uploadId)).toEqual(
      [one, two, three].map(({ length }, i) => ({
        PartNumber: i + 1,
        ETag: `"${uploadId}-${i + 1}-${length}"`,
        size: length,
      }))
    )
    await finish(3, 1, 2)
    expect((await stored()).equals(whole)).toBe(true)
    expect(await movedFrom(file)).toBe(true)
    await expect(stat(folder)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('go in place without a named part size, even when the short last one arrives first', async () => {
    const file = await stat(join(folder, 'file'))
    const size = 5 * 1024 * 1024
    const large = Buffer.concat([
      Buffer.alloc(size, 'a'),
      Buffer.alloc(size, 'b'),
      Buffer.alloc(9000, 'c'),
    ])
    for (const part of [3, 2, 1]) {
      const data = large.subarray((part - 1) * size, part * size)
      await provider.uploadPartStream(
        path,
        uploadId,
        part,
        pieces(data),
        size,
        undefined,
        { length: data.length, totalSize: large.length }
      )
    }
    expect(await readdir(folder)).toEqual(
      expect.arrayContaining(['placed-1', 'placed-2', 'part-3'])
    )
    await finish(1, 2, 3)
    expect((await stored()).equals(large)).toBe(true)
    expect(await movedFrom(file)).toBe(true)
  })

  it.each([900, 5000])(
    'can have any size, whatever part size was named (%s)',
    async (partSize) => {
      const cut = [
        whole.subarray(0, 900),
        whole.subarray(900, 7000),
        whole.subarray(7000, 7001),
        whole.subarray(7001),
      ]
      for (const part of [4, 2, 1, 3])
        await send(part, cut[part - 1], { partSize })
      await finish(1, 2, 3, 4)
      expect((await stored()).equals(whole)).toBe(true)
    }
  )

  it('are never overwritten by one that breaks off, and are replaced by one that arrives', async () => {
    await send(1, one)
    await send(2, two)
    await send(3, three)
    await expect(
      send(1, Buffer.alloc(3000, 'z'), { length: one.length })
    ).rejects.toThrow('incomplete')
    const other = Buffer.alloc(two.length, 'y')
    await send(2, other)
    await finish(1, 2, 3)
    expect((await stored()).equals(Buffer.concat([one, other, three]))).toBe(
      true
    )
  })

  it('can be sent again in place after breaking off', async () => {
    const file = await stat(join(folder, 'file'))
    await send(1, one)
    await expect(
      send(2, two.subarray(0, 3000), { length: two.length })
    ).rejects.toThrow('incomplete')
    expect(await provider.listUploadedParts(path, uploadId)).toHaveLength(1)
    await send(2, two)
    await send(3, three)
    await finish(1, 2, 3)
    expect((await stored()).equals(whole)).toBe(true)
    expect(await movedFrom(file)).toBe(true)
  })

  it('never substitutes the old bytes when a replacement part cannot be read', async () => {
    await send(1, one)
    await send(2, two)
    await send(3, three)
    const replacement = Buffer.alloc(two.length, 'r')
    await send(2, replacement)
    unreadable.add(join(folder, 'part-2'))
    await expect(finish(1, 2, 3)).rejects.toMatchObject({ code: 'EIO' })
    await expect(stored()).rejects.toMatchObject({ code: 'ENOENT' })

    unreadable.clear()
    await finish(1, 2, 3)
    expect(await stored()).toEqual(Buffer.concat([one, replacement, three]))
  })

  it('leave the finished file alone when one is still arriving', async () => {
    const file = await stat(join(folder, 'file'))
    await send(1, one)
    await send(3, three)
    let release = () => {}
    const late = send(2, Buffer.alloc(two.length, 'z'), {
      wait: new Promise<void>((resolve) => {
        release = resolve
      }),
    })
    const settled = late.catch(() => {})
    await expect.poll(() => readdir(folder)).toContain('placed-2')
    // The same part again, complete.
    await send(2, two)
    await finish(1, 2, 3)
    release()
    await settled
    expect((await stored()).equals(whole)).toBe(true)
    expect(await movedFrom(file)).toBe(false)
  })

  it('of an upload begun before the upgrade are kept, and the rest can follow', async () => {
    const earlier = join(root, 'tmp/local-multipart', uploadId)
    await rm(folder, { recursive: true })
    await mkdir(earlier, { recursive: true })
    await writeFile(join(earlier, 'part-1'), one)
    await writeFile(join(earlier, 'part-3'), three)
    expect(await provider.listUploadedParts(path, uploadId)).toHaveLength(2)
    await send(2, two)
    await finish(1, 2, 3)
    expect((await stored()).equals(whole)).toBe(true)
    await expect(stat(earlier)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('can be completed after finishing without one of them', async () => {
    await send(1, one)
    await send(3, three)
    await expect(finish(1, 2, 3)).rejects.toThrow('Part 2 has not arrived')
    await send(2, two)
    await finish(1, 2, 3)
    expect((await stored()).equals(whole)).toBe(true)
  })

  it('never fill in for one that was left out or lost', async () => {
    await send(1, one)
    await send(2, two)
    await send(3, three)
    await finish(1, 3)
    expect((await stored()).equals(Buffer.concat([one, three]))).toBe(true)
  })

  it('end the file where the last one ends, not where a broken one got to', async () => {
    await send(1, one)
    await expect(
      send(2, Buffer.concat([two, three]), { length: two.length })
    ).rejects.toThrow('incomplete')
    await finish(1)
    expect((await stored()).equals(one)).toBe(true)
  })

  it('have to be sent again when the machine went down after they arrived', async () => {
    await send(1, one)
    await send(2, two)
    await utimes(join(folder, 'placed-1'), 1, 1)
    expect(
      (await provider.listUploadedParts(path, uploadId)).map(
        (part) => part.PartNumber
      )
    ).toEqual([2])
    await send(1, one)
    await send(3, three)
    await finish(1, 2, 3)
    expect((await stored()).equals(whole)).toBe(true)
  })
})

describe('a part that breaks off', () => {
  const MiB = 1024 * 1024
  const size = 3 * MiB
  const data = (part: number) => Buffer.alloc(size, `${part}`)
  const sendAll = (part: number, wait?: Promise<unknown>) =>
    provider.uploadPartStream(
      path,
      uploadId,
      part,
      (async function* () {
        yield data(part).subarray(0, MiB)
        await wait
        yield data(part).subarray(MiB)
      })(),
      size,
      undefined,
      { length: size, partSize: size, totalSize: 4 * size }
    )
  /** Writes the first MiB of a part, then waits to be ended. */
  function begin(part: number) {
    let end = (_error?: Error) => {}
    const ended = new Promise<void>((resolve, reject) => {
      end = (error) => (error ? reject(error) : resolve())
    })
    const sent = sendAll(part, ended)
    const written = expect
      .poll(async () => {
        const file = await readFile(join(folder, 'file'))
        return file.subarray((part - 1) * size)[MiB - 1]
      })
      .toBe(`${part}`.charCodeAt(0))
    return {
      written,
      finish: () => (end(), sent),
      breakOff: () => {
        end(new Error('no space left'))
        return expect(sent).rejects.toThrow('no space left')
      },
    }
  }
  const fileSize = async () => (await stat(join(folder, 'file'))).size
  const isWhole = async () =>
    (await stored()).equals(Buffer.concat([1, 2, 3, 4].map(data)))

  it('cannot overwrite the next part before a length mismatch is noticed', async () => {
    await sendAll(2)
    // A write large enough to flush to disk before the stream ends.
    const overlong = Buffer.alloc(size + 1, 'x')
    await expect(
      provider.uploadPartStream(
        path,
        uploadId,
        1,
        pieces(overlong),
        4 * size,
        undefined,
        { length: size, partSize: size, totalSize: 4 * size }
      )
    ).rejects.toThrow('incomplete')

    await Promise.all([1, 3, 4].map((part) => sendAll(part)))
    await finish(1, 2, 3, 4)
    expect(await isWhole()).toBe(true)
  })

  it('gives back the space it took', async () => {
    await sendAll(1)
    const second = begin(2)
    await second.written
    expect(await fileSize()).toBe(size + MiB)
    await second.breakOff()
    expect(await fileSize()).toBe(size)
  })

  it('gives back the space of all that broke off, whichever ends last', async () => {
    for (const order of [
      [1, 2, 3],
      [3, 2, 1],
      [2, 3, 1],
    ]) {
      const parts = new Map(order.map((part) => [part, begin(part)]))
      await Promise.all([...parts.values()].map((part) => part.written))
      for (const part of order) await parts.get(part)!.breakOff()
      expect(await fileSize()).toBe(0)
    }
    const together = [1, 2, 3].map(begin)
    await Promise.all(together.map((part) => part.written))
    await Promise.all(together.map((part) => part.breakOff()))
    // The slowest cut may leave a longer file, but nothing in it.
    expect((await stat(join(folder, 'file'))).blocks).toBe(0)
  })

  it('takes no bytes from the parts around it that are still arriving', async () => {
    const parts = [1, 2, 3, 4].map(begin)
    await Promise.all(parts.map((part) => part.written))
    const [first, second, third, fourth] = parts
    await fourth.breakOff()
    expect(await fileSize()).toBe(3 * size)
    await second.breakOff()
    await Promise.all([first.finish(), third.finish()])
    await Promise.all([sendAll(2), sendAll(4)])
    await finish(1, 2, 3, 4)
    expect(await isWhole()).toBe(true)
  })

  it('takes no bytes from a part another process is writing', async () => {
    const second = begin(2)
    await second.written
    await writeFile(join(folder, 'placed-3'), '')
    await second.breakOff()
    expect(await fileSize()).toBe(3 * size)
  })

  it('takes no bytes from a part that starts between the look at the claims and the cut', async () => {
    const second = begin(2)
    await second.written
    listed.push(() => sendAll(3))
    await second.breakOff()
    expect(await fileSize()).toBe(0)
    await Promise.all([1, 2, 4].map((part) => sendAll(part)))
    await finish(1, 2, 3, 4)
    expect(await isWhole()).toBe(true)
  })

  it('takes no bytes from a part that looked for a cut just before it', async () => {
    const second = begin(2)
    await second.written
    let brokeOff: Promise<unknown> | undefined
    // Part 3 looks, the cut looks, part 3 arrives, and only then the file is cut.
    listed.push(
      () =>
        new Promise<void>((resolve) => {
          listed.push(() => (resolve(), third))
          brokeOff = second.breakOff()
        })
    )
    const third = sendAll(3)
    await third
    await brokeOff
    await Promise.all([1, 2, 4].map((part) => sendAll(part)))
    await finish(1, 2, 3, 4)
    expect(await isWhole()).toBe(true)
  })

  it('leaves nothing behind when the part it stopped at gives up its place too', async () => {
    const second = begin(2)
    await second.written
    await writeFile(join(folder, 'cut-id'), '')
    listed.push(() => second.breakOff())
    await sendAll(3)
    expect(await fileSize()).toBe(0)
  })

  it('is out of the file before another part may write there', async () => {
    const file = await stat(join(folder, 'file'))
    // What another process, or one that was killed, leaves while it cuts.
    await writeFile(join(folder, 'cut-id'), '')
    for (const part of [1, 2, 3, 4]) await sendAll(part)
    expect(await fileSize()).toBe(0)
    await finish(1, 2, 3, 4)
    expect(await isWhole()).toBe(true)
    expect(await movedFrom(file)).toBe(false)
  })
})

describe('the sweep of abandoned parts', () => {
  it('frees folders no session knows after a day, those of earlier versions too', async () => {
    const day = 24 * 60 * 60 * 1000
    const old = Date.now() / 1000 - 25 * 60 * 60
    const folders = {
      known: 'uploads/.parts/local-known',
      busy: 'uploads/.parts/local-busy',
      abandoned: 'uploads/.parts/local-abandoned',
      earlier: 'tmp/local-multipart/local-earlier',
    }
    for (const dir of Object.values(folders)) {
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'file'), 'bytes')
      if (dir !== folders.busy) await utimes(join(dir, 'file'), old, old)
      await utimes(dir, old, old)
    }
    await removeAbandonedParts(new Set(['local-known']), day)
    expect((await readdir('uploads/.parts')).sort()).toEqual(
      ['local-busy', 'local-known', uploadId].sort()
    )
    expect(await readdir('tmp/local-multipart')).toEqual([])
    // The Maintenance scan lists stored files, and these aren't any yet.
    expect((await provider.listObjects()).objects).toEqual([])
  })
})
