import { randomBytes } from 'node:crypto'
import { Readable } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { StorageProvider } from '@/lib/storage/types'

export interface ContractContext {
  provider: StorageProvider
  // Unique path prefix (under uploads/) for a given test run, to avoid
  // collisions between providers/tests sharing a backend.
  prefix: string
  cleanup?: () => Promise<void>
}

async function streamToBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of stream) {
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}

let counter = 0
function uniqueName(prefix: string, name: string): string {
  counter += 1
  return `${prefix}/${counter}-${name}`
}

/**
 * The single source of truth for how a StorageProvider must behave. Run it
 * against every backend (local, S3, future providers) so they are guaranteed
 * interchangeable.
 */
export function runStorageProviderContract(
  label: string,
  setup: () => Promise<ContractContext>
) {
  describe(`StorageProvider contract: ${label}`, () => {
    let provider: StorageProvider
    let prefix: string
    let cleanup: ContractContext['cleanup']

    beforeEach(async () => {
      ;({ provider, prefix, cleanup } = await setup())
    })
    afterEach(() => cleanup?.())

    it('uploadFile + getFileSize + getFileStream round-trips bytes', async () => {
      const data = Buffer.from('hello storage world')
      const path = uniqueName(prefix, 'roundtrip.bin')

      await provider.uploadFile(data, path, 'application/octet-stream')

      expect(await provider.getFileSize(path)).toBe(data.length)
      const read = await streamToBuffer(await provider.getFileStream(path))
      expect(read.equals(data)).toBe(true)
    })

    it('overwrites bytes in place', async () => {
      const path = uniqueName(prefix, 'overwrite.bin')
      const type = 'application/octet-stream'
      await provider.uploadFile(Buffer.from('0123456789'), path, type)
      await provider.overwrite(path, {
        mimeType: type,
        size: 10,
        edits: [
          { at: 2, bytes: Buffer.from('ab') },
          { at: 9, bytes: Buffer.from('c') },
        ],
      })
      const read = await streamToBuffer(await provider.getFileStream(path))
      expect(read.toString()).toBe('01ab45678c')
    })

    it.each([false, true])(
      'retains bytes until a delayed consumer reads them (range: %s)',
      async (ranged) => {
        const data = Buffer.from('0123456789')
        const path = uniqueName(prefix, 'delayed-read.bin')
        await provider.uploadFile(data, path, 'application/octet-stream')
        const stream = await provider.getFileStream(
          path,
          ranged ? { start: 2, end: 6 } : undefined
        )
        // Response setup and audit writes can yield before reading starts.
        // Yield through a full event-loop turn so an eager resume loses data.
        await setImmediate()
        const read = await streamToBuffer(stream)
        expect(read).toEqual(ranged ? data.subarray(2, 7) : data)
      }
    )

    it('getFileStream honors inclusive ranges and open-ended ranges', async () => {
      const data = Buffer.from('0123456789')
      const path = uniqueName(prefix, 'range.bin')
      await provider.uploadFile(data, path, 'application/octet-stream')

      const slice = await streamToBuffer(
        await provider.getFileStream(path, { start: 2, end: 5 })
      )
      expect(slice.toString()).toBe('2345')

      const tail = await streamToBuffer(
        await provider.getFileStream(path, { start: 7 })
      )
      expect(tail.toString()).toBe('789')
    })

    it('uploadStream reports size and stores identical bytes', async () => {
      const data = Buffer.from('streamed content here '.repeat(100))
      const path = uniqueName(prefix, 'streamed.bin')

      const { size } = await provider.uploadStream(
        Readable.from([data]),
        path,
        'text/plain'
      )
      expect(size).toBe(data.length)

      const read = await streamToBuffer(await provider.getFileStream(path))
      expect(read.equals(data)).toBe(true)
    })

    it('multipart upload concatenates out-of-order parts correctly', async () => {
      const path = uniqueName(prefix, 'multipart.bin')
      // Larger than a file stream's 64 KiB buffer, so joining takes many reads.
      const part1 = randomBytes(200 * 1024)
      const part2 = randomBytes(200 * 1024)
      const part3 = randomBytes(17 * 1024)

      const uploadId = await provider.initializeMultipartUpload(
        path,
        'application/octet-stream'
      )

      // Upload out of order on purpose.
      const r2 = await provider.uploadPart(path, uploadId, 2, part2)
      const r1 = await provider.uploadPart(path, uploadId, 1, part1)
      const r3 = await provider.uploadPart(path, uploadId, 3, part3)

      await provider.completeMultipartUpload(path, uploadId, [
        { ETag: r1.ETag, PartNumber: 1 },
        { ETag: r2.ETag, PartNumber: 2 },
        { ETag: r3.ETag, PartNumber: 3 },
      ])

      const expected = Buffer.concat([part1, part2, part3])
      const read = await streamToBuffer(await provider.getFileStream(path))
      expect(read.equals(expected)).toBe(true)
      expect(await provider.getFileSize(path)).toBe(expected.length)
    })

    it('deleteFile removes the object', async () => {
      const path = uniqueName(prefix, 'to-delete.bin')
      await provider.uploadFile(
        Buffer.from('bye'),
        path,
        'application/octet-stream'
      )
      expect(await provider.getFileSize(path)).toBe(3)

      await provider.deleteFile(path)
      await expect(provider.getFileSize(path)).rejects.toBeDefined()
    })
  })
}
