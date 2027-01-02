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
  resolveDestination: (info: { filename: string }) => Promise<{
    filePath: string
    urlPath: string
    displayName: string
    urlSafeName: string
  }>,
  options: {
    storageProvider?: StorageProvider
    maxBytes?: number
    quotaLimitBytes?: number
  } = {}
) {
  return parseSingleFileUpload({
    removeLocation: async () => true,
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

  it('keeps only the form fields that are upload options', async () => {
    const field = (name: string, value: string) =>
      `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`
    const unknown = Array.from({ length: 500 }, (_, index) =>
      field(`extra-${index}`, 'x'.repeat(1024))
    ).join('')
    const result = await parse(
      Buffer.concat([
        Buffer.from(unknown + field('password', 'open sesame')),
        multipart(Buffer.from('report.txt')),
      ]),
      destination
    )
    expect(result.upload).toMatchObject({ size: 'fixture bytes'.length })
    expect(result.fields).toEqual({
      password: 'open sesame',
      visibility: 'PUBLIC',
    })
  })

  // `curl -F password=@pw.txt` sends the password as a file, and a part of the
  // type application/octet-stream is one even without a filename.
  it.each([
    'name="password"; filename="pw.txt"',
    'name="password"\r\nContent-Type: application/octet-stream',
    'name="file"; filename="second.txt"',
  ])('refuses a second file instead of ignoring it: %j', async (headers) => {
    const end = `--${boundary}--\r\n`
    const payload = Buffer.concat([
      multipart(Buffer.from('report.txt')).subarray(0, -end.length),
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; ${headers}\r\n\r\nopen sesame\r\n${end}`
      ),
    ])
    await expect(parse(payload, destination)).rejects.toMatchObject({
      status: 400,
      message: 'Send one file per request, and every option as a text field.',
    })
  })

  it('ignores the file inputs a form leaves empty, before and after the file', async () => {
    const unused = (name: string) =>
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename=""\r\nContent-Type: application/octet-stream\r\n\r\n\r\n`
      )
    const end = Buffer.from(`--${boundary}--\r\n`)
    const result = await parse(
      Buffer.concat([
        unused('cover'),
        multipart(Buffer.from('report.txt')).subarray(0, -end.length),
        unused('second'),
        unused('file'),
        end,
      ]),
      destination
    )
    expect(result).toMatchObject({
      upload: { displayName: 'report.txt', size: 'fixture bytes'.length },
      fields: { visibility: 'PUBLIC' },
    })
  })

  it('fails promptly when the destination is rejected instead of stalling the request', async () => {
    await expect(
      parse(
        multipart(Buffer.from('report.txt'), 'x'.repeat(256 * 1024)),
        async () => {
          throw new Error('Invalid filename.')
        }
      )
    ).rejects.toThrow('Invalid filename.')
  }, 10_000)

  it('fails promptly when storage rejects the bytes', async () => {
    const failing = {
      uploadStream: async (stream: Readable) => {
        for await (const _chunk of stream) throw new Error('bucket unavailable')
        return { size: 0 }
      },
    } as unknown as StorageProvider
    await expect(
      parse(
        multipart(Buffer.from('report.txt'), 'x'.repeat(256 * 1024)),
        destination,
        { storageProvider: failing }
      )
    ).rejects.toThrow('bucket unavailable')
  }, 10_000)

  const whole = multipart(Buffer.from('report.txt')).toString()
  const form = `multipart/form-data; boundary=${boundary}`
  it.each([
    ['cut off inside the file', form, whole.slice(0, whole.indexOf('bytes'))],
    ['without its last boundary', form, whole.slice(0, -6)],
    [
      'cut off inside a header',
      form,
      whole.slice(0, whole.indexOf('filename')),
    ],
    ['with a null byte in a header', form, whole.replace('report', 're\0port')],
    ['without a body', form, null],
    ['without a boundary', 'multipart/form-data', whole],
  ])('refuses a form %s as invalid', async (_case, contentType, body) => {
    await expect(
      parseSingleFileUpload({
        removeLocation: async () => true,
        req: new Request('https://flare.test/api/files', {
          method: 'POST',
          headers: { 'content-type': contentType },
          body,
        }),
        storageProvider: storage,
        maxBytes: 1024 * 1024,
        quotaLimitBytes: Infinity,
        resolveDestination: destination,
      })
    ).rejects.toMatchObject({ status: 400, message: 'Invalid form data.' })
  })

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

/** An upload of which the client has sent only the first bytes so far. */
function partialUpload(
  uploadStream: StorageProvider['uploadStream'],
  {
    field = 'file',
    ...options
  }: Partial<Parameters<typeof parseSingleFileUpload>[0]> & {
    field?: string
  } = {}
) {
  const client = new AbortController()
  let body!: ReadableStreamDefaultController<Uint8Array>
  const result = parseSingleFileUpload({
    removeLocation: async () => true,
    req: new Request('https://flare.test/api/files', {
      method: 'POST',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          body = controller
          controller.enqueue(
            Buffer.from(
              `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="clip.bin"\r\nContent-Type: application/octet-stream\r\n\r\n0123`
            )
          )
        },
      }),
      // @ts-expect-error -- Node fetch duplex option for streaming request bodies
      duplex: 'half',
      signal: client.signal,
    }),
    storageProvider: { uploadStream } as unknown as StorageProvider,
    maxBytes: 1024 * 1024,
    quotaLimitBytes: Infinity,
    resolveDestination: destination,
    ...options,
  })
  return {
    result,
    send: (text: string) => body.enqueue(Buffer.from(text)),
    leave: () => client.abort(new Error('client left')),
  }
}

describe('uploads whose client leaves', () => {
  it('raises no uncaught exception during an ignored file field', async () => {
    const uncaught: Error[] = []
    const onUncaught = (error: Error) => uncaught.push(error)
    process.on('uncaughtException', onUncaught)
    try {
      const { result, leave } = partialUpload(vi.fn(), { field: 'other' })
      await new Promise((resolve) => setTimeout(resolve, 25))
      leave()
      await expect(result).rejects.toThrow('client left')
      await new Promise((resolve) => setTimeout(resolve, 25))
      expect(uncaught).toEqual([])
    } finally {
      process.off('uncaughtException', onUncaught)
    }
  })

  it('stops the active write and waits for it to settle', async () => {
    let stored: Readable | undefined
    let storageSignal: AbortSignal | undefined
    let settled = false
    const { result, leave } = partialUpload(
      async (stream, _path, _mime, signal) => {
        stored = stream
        storageSignal = signal
        await new Promise((resolve) =>
          signal?.addEventListener('abort', () => setTimeout(resolve, 35))
        )
        settled = true
        throw new Error('storage write closed')
      }
    )
    await vi.waitFor(() => expect(stored).toBeDefined())
    leave()
    // Cleanup after the rejection must never race a closing local file write.
    await expect(result).rejects.toThrow('client left')
    expect(settled).toBe(true)
    expect(storageSignal?.aborted).toBe(true)
    expect(stored?.destroyed).toBe(true)
  })

  it('cleans up a write that finishes after the grace period', async () => {
    const cleaned: string[] = []
    let finish: (() => void) | undefined
    const { result, leave } = partialUpload(
      async () => {
        await new Promise<void>((resolve) => {
          finish = resolve
        })
        return { size: 4 }
      },
      { settleGraceMs: 30, onLateCleanup: (path) => cleaned.push(path) }
    )
    await vi.waitFor(() => expect(finish).toBeDefined())
    leave()
    await expect(result).rejects.toThrow('client left')
    expect(cleaned).toEqual([])
    finish!()
    await vi.waitFor(() =>
      expect(cleaned).toEqual(['uploads/owner/key/file.bin'])
    )
  })

  it('waits for the write when the client leaves right at the size limit', async () => {
    let finish: (() => void) | undefined
    let settled = false
    const { result, send, leave } = partialUpload(
      async (stream) => {
        stream.resume()
        await new Promise<void>((resolve) => {
          finish = resolve
        })
        settled = true
        throw new Error('storage write closed')
      },
      { maxBytes: 8 }
    )
    await vi.waitFor(() => expect(finish).toBeDefined())
    send('456789abcdef')
    setTimeout(leave, 10)
    setTimeout(() => finish!(), 50)
    expect((await result).limitHit).toBe('size')
    expect(settled).toBe(true)
  })
})
