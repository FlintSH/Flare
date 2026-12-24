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
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  LocalStorageProvider,
  removeAbandonedParts,
} from '@/lib/storage/providers/local'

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
