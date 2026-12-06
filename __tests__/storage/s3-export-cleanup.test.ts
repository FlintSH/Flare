import {
  AbortMultipartUploadCommand,
  DeleteObjectCommand,
  ListMultipartUploadsCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'
import { mockClient } from 'aws-sdk-client-mock'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  S3StorageProvider,
  uploadPartSize,
  uploadQueueSize,
} from '@/lib/storage/providers/s3'

const provider = () =>
  new S3StorageProvider({
    bucket: 'test-bucket',
    region: 'us-east-1',
    accessKeyId: 'test',
    secretAccessKey: 'test',
    endpoint: 'http://localhost:9000',
    forcePathStyle: true,
  })

let s3: ReturnType<typeof mockClient>
beforeEach(() => {
  s3 = mockClient(S3Client)
  s3.on(DeleteObjectCommand).resolves({})
  s3.on(AbortMultipartUploadCommand).resolves({})
})
afterEach(() => s3.restore())

describe('deleting a data export from S3', () => {
  it('also gives back the parts of an upload a stopped process left unfinished', async () => {
    const key = '.exports/export-1-run-1.zip'
    s3.on(ListMultipartUploadsCommand).resolves({
      Uploads: [
        { Key: key, UploadId: 'left-behind' },
        // Same prefix, another run's ZIP: not this deletion's to abort.
        { Key: `${key}.other`, UploadId: 'someone-else' },
      ],
    })

    await provider().deleteFile(`uploads/${key}`)

    expect(
      s3.commandCalls(ListMultipartUploadsCommand)[0].args[0].input
    ).toMatchObject({ Bucket: 'test-bucket', Prefix: key })
    const aborted = s3.commandCalls(AbortMultipartUploadCommand)
    expect(aborted.map((call) => call.args[0].input)).toEqual([
      { Bucket: 'test-bucket', Key: key, UploadId: 'left-behind' },
    ])
    expect(s3.commandCalls(DeleteObjectCommand)[0].args[0].input).toEqual({
      Bucket: 'test-bucket',
      Key: key,
    })
  })

  it('leaves ordinary file deletions to a single request', async () => {
    await provider().deleteFile('uploads/alexm/1/photo.png')
    expect(s3.commandCalls(ListMultipartUploadsCommand)).toHaveLength(0)
    expect(s3.commandCalls(DeleteObjectCommand)).toHaveLength(1)
  })

  it('still deletes the ZIP when the service can’t list uploads', async () => {
    s3.on(ListMultipartUploadsCommand).rejects(
      Object.assign(new Error('Not implemented'), { name: 'NotImplemented' })
    )
    await provider().deleteFile('uploads/.exports/export-1-run-1.zip')
    expect(s3.commandCalls(DeleteObjectCommand)).toHaveLength(1)
  })

  it('deletes a ZIP whose upload completed just as it was cancelled', async () => {
    let finish!: () => void
    s3.on(ListMultipartUploadsCommand).resolves({})
    s3.on(PutObjectCommand).callsFake(
      () => new Promise((resolve) => (finish = () => resolve({})))
    )
    const cancel = new AbortController()
    const upload = provider().uploadStream(
      Readable.from([Buffer.from('a small export')]),
      'uploads/.exports/export-1-run-1.zip',
      'application/zip',
      cancel.signal
    )
    await vi.waitFor(() =>
      expect(s3.commandCalls(PutObjectCommand)).toHaveLength(1)
    )
    // Cancelled while the write is on its way: it lands anyway.
    cancel.abort(new Error('cancelled'))
    finish()
    await expect(upload).rejects.toThrow('cancelled')
    expect(s3.commandCalls(DeleteObjectCommand)).toHaveLength(1)
  })

  it('keeps upload buffers near 64 MiB however large the export', () => {
    for (const bytes of [1e6, 100e9, 600e9, 1024 ** 4]) {
      const part = uploadPartSize(bytes)
      const queue = uploadQueueSize(part)
      expect(queue).toBeGreaterThanOrEqual(1)
      expect(queue * part).toBeLessThanOrEqual(Math.max(64 * 1024 ** 2, part))
    }
  })

  it('gives up on a cancelled upload S3 never answers', async () => {
    s3.on(PutObjectCommand).callsFake(() => new Promise(() => {}))
    const storage = provider()
    storage.cancelGraceMs = 50
    const cancel = new AbortController()
    const upload = storage.uploadStream(
      Readable.from([Buffer.from('a small export')]),
      'uploads/.exports/export-1-run-1.zip',
      'application/zip',
      cancel.signal
    )
    await vi.waitFor(() =>
      expect(s3.commandCalls(PutObjectCommand)).toHaveLength(1)
    )
    cancel.abort(new Error('cancelled'))
    // The worker is free again, though the request never came back.
    await expect(upload).rejects.toThrow('cancelled')
  })

  it('deletes a ZIP that lands after a cancelled upload was given up on', async () => {
    let finish!: () => void
    s3.on(ListMultipartUploadsCommand).resolves({})
    s3.on(PutObjectCommand).callsFake(
      () => new Promise((resolve) => (finish = () => resolve({})))
    )
    const storage = provider()
    storage.cancelGraceMs = 50
    const cancel = new AbortController()
    const upload = storage.uploadStream(
      Readable.from([Buffer.from('a small export')]),
      'uploads/.exports/export-1-run-1.zip',
      'application/zip',
      cancel.signal
    )
    await vi.waitFor(() =>
      expect(s3.commandCalls(PutObjectCommand)).toHaveLength(1)
    )
    cancel.abort(new Error('cancelled'))
    await expect(upload).rejects.toThrow('cancelled')
    expect(s3.commandCalls(DeleteObjectCommand)).toHaveLength(0)
    // The write S3 was still holding completes after all.
    finish()
    await vi.waitFor(() =>
      expect(s3.commandCalls(DeleteObjectCommand)).toHaveLength(1)
    )
  })

  it('deletes the ZIP when S3 never answers the upload listing', async () => {
    s3.on(ListMultipartUploadsCommand).callsFake(() => new Promise(() => {}))
    // Answered a moment later, as a real request is.
    s3.on(DeleteObjectCommand).callsFake(
      () => new Promise((resolve) => setTimeout(() => resolve({}), 20))
    )
    const storage = provider()
    storage.cleanupDeadlineMs = 50
    await storage.deleteFile('uploads/.exports/export-1-run-1.zip')
    expect(s3.commandCalls(DeleteObjectCommand)).toHaveLength(1)
  })

  it('fails, to be tried again, a ZIP deletion S3 never answers', async () => {
    s3.on(ListMultipartUploadsCommand).resolves({})
    s3.on(DeleteObjectCommand).callsFake(() => new Promise(() => {}))
    const storage = provider()
    storage.cleanupDeadlineMs = 50
    await expect(
      storage.deleteFile('uploads/.exports/export-1-run-1.zip')
    ).rejects.toThrow()
  })

  it('lets the cleanup queue stop a deletion, and only the queue', async () => {
    const stop = new AbortController()
    await provider().deleteFile('uploads/alexm/1/queued.png', stop.signal)
    await provider().deleteFile('uploads/alexm/1/photo.png')
    const [queued, direct] = s3.commandCalls(DeleteObjectCommand)
    expect((queued.args as unknown[])[1]).toEqual({ abortSignal: stop.signal })
    expect((direct.args as unknown[])[1]).toBeUndefined()
  })

  it('signs export downloads that nothing on the way may cache', async () => {
    const url = new URL(
      await provider().getDownloadUrl(
        'uploads/.exports/export-1-run-1.zip',
        'flare-data-export.zip',
        'application/zip',
        60
      )
    )
    expect(url.searchParams.get('response-cache-control')).toBe(
      'private, no-store'
    )
  })

  it('counts a signed URL’s lifetime from the time it was asked for', async () => {
    const asked = new Date('2026-12-06T12:00:00Z')
    const url = new URL(
      await provider().getDownloadUrl(
        'uploads/.exports/export-1-run-1.zip',
        'flare-data-export.zip',
        'application/zip',
        60,
        asked
      )
    )
    expect(url.searchParams.get('X-Amz-Date')).toBe('20261206T120000Z')
    expect(url.searchParams.get('X-Amz-Expires')).toBe('60')
  })
})
