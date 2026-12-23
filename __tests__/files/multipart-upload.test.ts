import { Readable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'

import { parseSingleFileUpload } from '@/lib/files/streaming-upload'
import type { StorageProvider } from '@/lib/storage'

const boundary = 'flare-test-boundary'

// Browsers and curl write the filename parameter as raw UTF-8 bytes.
function multipart(filename: Buffer, body = 'fixture bytes') {
  return Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="visibility"\r\n\r\nPUBLIC\r\n` +
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="`
    ),
    filename,
    Buffer.from(
      `"\r\nContent-Type: text/plain\r\n\r\n${body}\r\n--${boundary}--\r\n`
    ),
  ])
}

function request(payload: Buffer) {
  return new Request('https://flare.test/api/files', {
    method: 'POST',
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    body: new Uint8Array(payload),
  })
}

const storage = {
  uploadStream: async (stream: Readable) => {
    let size = 0
    for await (const chunk of stream) size += chunk.length
    return { size }
  },
} as unknown as StorageProvider

function parse(
  payload: Buffer,
  resolveDestination: Parameters<
    typeof parseSingleFileUpload
  >[0]['resolveDestination'],
  options: {
    storageProvider?: StorageProvider
    maxBytes?: number
    quotaLimitBytes?: number
  } = {}
) {
  return parseSingleFileUpload({
    req: request(payload),
    storageProvider: options.storageProvider ?? storage,
    maxBytes: options.maxBytes ?? 1024 * 1024,
    quotaLimitBytes: options.quotaLimitBytes ?? Infinity,
    resolveDestination,
  })
}

const destination = async ({ filename }: { filename: string }) => ({
  filePath: 'uploads/owner/key/file.bin',
  urlPath: '/owner/file.bin',
  displayName: filename,
  urlSafeName: 'file.bin',
})

describe('multipart uploads', () => {
  it('keeps a UTF-8 filename instead of reading it as Latin-1', async () => {
    const seen: string[] = []
    const result = await parse(
      multipart(Buffer.from('café 日本語.txt', 'utf8')),
      async ({ filename }) => {
        seen.push(filename)
        return {
          filePath: 'uploads/owner/key/file.txt',
          urlPath: '/owner/file.txt',
          displayName: filename,
          urlSafeName: 'file.txt',
        }
      }
    )
    expect(seen).toEqual(['café 日本語.txt'])
    expect(result.upload).toMatchObject({
      displayName: 'café 日本語.txt',
      size: 'fixture bytes'.length,
    })
    expect(result.fields).toEqual({ visibility: 'PUBLIC' })
  })

  it('still reads an RFC 5987 filename* parameter', async () => {
    const payload = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename*=UTF-8''na%C3%AFve.txt\r\n` +
        `Content-Type: text/plain\r\n\r\nx\r\n--${boundary}--\r\n`
    )
    const result = await parse(payload, async ({ filename }) => ({
      filePath: 'uploads/owner/key/naive.txt',
      urlPath: '/owner/naive.txt',
      displayName: filename,
      urlSafeName: 'naive.txt',
    }))
    expect(result.upload?.displayName).toBe('naïve.txt')
  })

  it('names the destination with the fields sent before the file, and answers them all', async () => {
    const late = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="late"\r\n\r\n1\r\n--${boundary}--\r\n`
    )
    const whole = multipart(Buffer.from('report.txt'))
    const seen: Record<string, string>[] = []
    const result = await parse(
      Buffer.concat([whole.subarray(0, -`--${boundary}--\r\n`.length), late]),
      async ({ fields, filename }) => {
        seen.push(fields)
        return destination({ filename })
      }
    )
    expect(seen).toEqual([{ visibility: 'PUBLIC' }])
    expect(result.fields).toEqual({ visibility: 'PUBLIC', late: '1' })
    expect(result.upload).toMatchObject({ displayName: 'report.txt' })
  })

  it('reads a file without a destination to its end, and stores none of it', async () => {
    const payload = multipart(
      Buffer.from('report.txt'),
      'x'.repeat(1024 * 1024)
    )
    let sent = 0
    const uploadStream = vi.fn()
    const result = await parseSingleFileUpload({
      req: new Request('https://flare.test/api/files', {
        method: 'POST',
        headers: request(payload).headers,
        body: new ReadableStream<Uint8Array>({
          pull(controller) {
            if (sent >= payload.length) return controller.close()
            controller.enqueue(payload.subarray(sent, (sent += 64 * 1024)))
          },
        }),
        duplex: 'half',
      } as RequestInit),
      storageProvider: { uploadStream } as unknown as StorageProvider,
      maxBytes: Infinity,
      quotaLimitBytes: Infinity,
      resolveDestination: async () => null,
    })
    expect(result).toMatchObject({ upload: null, limitHit: null })
    expect(sent).toBeGreaterThanOrEqual(payload.length)
    expect(uploadStream).not.toHaveBeenCalled()
  })

  it('fails promptly when the destination is rejected instead of stalling the request', async () => {
    const started = Date.now()
    await expect(
      parse(
        multipart(Buffer.from('report.txt'), 'x'.repeat(256 * 1024)),
        async () => {
          throw new Error('Invalid filename.')
        }
      )
    ).rejects.toThrow('Invalid filename.')
    expect(Date.now() - started).toBeLessThan(2_000)
  }, 10_000)

  it('fails promptly when storage rejects the bytes', async () => {
    const failing = {
      uploadStream: async (stream: Readable) => {
        for await (const _chunk of stream) throw new Error('bucket unavailable')
        return { size: 0 }
      },
    } as unknown as StorageProvider
    const started = Date.now()
    await expect(
      parse(
        multipart(Buffer.from('report.txt'), 'x'.repeat(256 * 1024)),
        destination,
        { storageProvider: failing }
      )
    ).rejects.toThrow('bucket unavailable')
    expect(Date.now() - started).toBeLessThan(2_000)
  }, 10_000)

  it.each([
    ['size', { maxBytes: 1024, quotaLimitBytes: Infinity }],
    ['quota', { maxBytes: 1024 * 1024, quotaLimitBytes: 1024 }],
  ] as const)(
    'reports the %s limit instead of an error',
    async (limitHit, limits) => {
      const result = await parse(
        multipart(Buffer.from('big.bin'), 'x'.repeat(64 * 1024)),
        destination,
        limits
      )
      expect(result).toMatchObject({ upload: null, limitHit })
    },
    10_000
  )

  it.each([
    ['size', { maxBytes: 1024, quotaLimitBytes: Infinity }],
    ['quota', { maxBytes: 1024 * 1024, quotaLimitBytes: 1024 }],
  ] as const)(
    'reports the %s limit reached while the destination is still being chosen',
    async (limitHit, limits) => {
      let stored = false
      const watched = {
        uploadStream: async (stream: Readable) => {
          stored = true
          return storage.uploadStream(stream, '', '')
        },
      } as unknown as StorageProvider
      const result = await parse(
        multipart(Buffer.from('big.bin'), 'x'.repeat(64 * 1024)),
        async (info) => {
          await new Promise((resolve) => setTimeout(resolve, 50))
          return destination(info)
        },
        { ...limits, storageProvider: watched }
      )
      expect(result).toMatchObject({ upload: null, limitHit })
      expect(stored).toBe(false)
    },
    10_000
  )

  it('reports a limit reached before storage starts reading', async () => {
    // Local storage creates the directory before it reads the stream.
    const slow = {
      uploadStream: async (stream: Readable) => {
        await new Promise((resolve) => setTimeout(resolve, 50))
        return storage.uploadStream(stream, '', '')
      },
    } as unknown as StorageProvider
    const result = await parse(
      multipart(Buffer.from('big.bin'), 'x'.repeat(64 * 1024)),
      destination,
      { maxBytes: 1024, storageProvider: slow }
    )
    expect(result).toMatchObject({ upload: null, limitHit: 'size' })
  }, 10_000)

  // A limit of 1.2 MB is 1,258,291.2 bytes.
  it.each([
    ['size', 'maxBytes'],
    ['quota', 'quotaLimitBytes'],
  ] as const)(
    'refuses a file over a %s limit with a fraction of a byte',
    async (kind, option) => {
      for (const [bytes, limit] of [
        [11, 10.5],
        [64 * 1024, 1024.25],
        [1, 0.5],
      ]) {
        const result = await parse(
          multipart(Buffer.from('big.bin'), 'x'.repeat(bytes)),
          destination,
          { [option]: limit }
        )
        expect(result).toMatchObject({ upload: null, limitHit: kind })
      }
    }
  )

  it('keeps a file that fills its limit to the last byte', async () => {
    for (const limit of [10, 10.5]) {
      const result = await parse(
        multipart(Buffer.from('fits.bin'), 'x'.repeat(10)),
        destination,
        { maxBytes: limit }
      )
      expect(result).toMatchObject({ upload: { size: 10 }, limitHit: null })
    }
  })
})
