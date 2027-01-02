import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  GetObjectCommand,
  ListPartsCommand,
  S3Client,
  UploadPartCommand,
  UploadPartCopyCommand,
} from '@aws-sdk/client-s3'
import { mockClient } from 'aws-sdk-client-mock'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { S3StorageProvider } from '@/lib/storage/providers/s3'

describe('S3 multipart uploads', () => {
  const path = 'uploads/alice/id/movie.bin'
  const uploadId = 'multipart-id'
  const expected = {
    Bucket: 'test-bucket',
    Key: 'alice/id/movie.bin',
    UploadId: uploadId,
  }
  const part = (PartNumber: number) => ({
    PartNumber,
    ETag: `"etag-${PartNumber}"`,
    Size: PartNumber * 100,
  })
  let s3: ReturnType<typeof mockClient>
  let provider: S3StorageProvider
  beforeEach(() => {
    s3 = mockClient(S3Client)
    provider = new S3StorageProvider({
      bucket: 'test-bucket',
      region: 'us-east-1',
      accessKeyId: 'test',
      secretAccessKey: 'test',
      endpoint: 'http://localhost:9000',
      forcePathStyle: true,
    })
  })
  afterEach(() => {
    provider.retire()
    s3.restore()
  })

  it('follows all part pages and sends completion in part order', async () => {
    s3.on(ListPartsCommand)
      .resolvesOnce({
        Parts: [part(2), part(1)],
        IsTruncated: true,
        NextPartNumberMarker: '2',
      })
      .resolves({ Parts: [part(3)], IsTruncated: false })
    const parts = await provider.listUploadedParts(path, uploadId)
    expect(parts).toEqual(
      [1, 2, 3].map((PartNumber) => ({
        PartNumber,
        ETag: part(PartNumber).ETag,
        size: part(PartNumber).Size,
      }))
    )
    expect(
      s3.commandCalls(ListPartsCommand).map((call) => call.args[0].input)
    ).toEqual([expected, { ...expected, PartNumberMarker: '2' }])

    const completion = parts.map(({ ETag, PartNumber }) => ({
      ETag,
      PartNumber,
    }))
    s3.on(CompleteMultipartUploadCommand).resolves({})
    await provider.completeMultipartUpload(
      path,
      uploadId,
      [...completion].reverse()
    )
    expect(
      s3
        .commandCalls(CompleteMultipartUploadCommand)
        .map((call) => call.args[0].input)
    ).toEqual([{ ...expected, MultipartUpload: { Parts: completion } }])
  })

  describe('overwriting part of a large object', () => {
    const MiB = 1024 * 1024
    // The location of a phone video, across two windows of 8 MiB.
    const change = {
      mimeType: 'video/mp4',
      size: 600 * MiB,
      edits: [{ at: 560 * MiB - 2, bytes: Buffer.from('abcd') }],
    }
    const range = (value: string) => /(\d+)-(\d+)$/.exec(value)!.map(Number)
    beforeEach(() => {
      s3.on(CreateMultipartUploadCommand).resolves({ UploadId: uploadId })
      s3.on(GetObjectCommand).callsFake(async ({ Range }) => {
        const [, start, end] = range(Range)
        return { Body: Readable.from([Buffer.alloc(end - start + 1, '.')]) }
      })
      s3.on(UploadPartCommand).callsFake(async ({ PartNumber }) => ({
        ETag: `"etag-${PartNumber}"`,
      }))
      s3.on(UploadPartCopyCommand).callsFake(async ({ PartNumber }) => ({
        CopyPartResult: { ETag: `"etag-${PartNumber}"` },
      }))
      s3.on(CompleteMultipartUploadCommand).resolves({})
      s3.on(AbortMultipartUploadCommand).resolves({})
    })

    it('sends only what is around it and has S3 copy the rest', async () => {
      await provider.overwrite(path, change)
      const copied = s3
        .commandCalls(UploadPartCopyCommand)
        .map((call) => call.args[0].input)
      const sent = s3
        .commandCalls(UploadPartCommand)
        .map((call) => call.args[0].input)
      expect(copied[0].CopySource).toBe('test-bucket/alice/id/movie.bin')
      expect(sent.map(({ Body }) => (Body as Buffer).length)).toEqual([
        8 * MiB,
        8 * MiB,
      ])
      expect((sent[0].Body as Buffer).subarray(-3).toString()).toBe('.ab')
      expect((sent[1].Body as Buffer).subarray(0, 3).toString()).toBe('cd.')
      // Every byte once, in order, in parts S3 accepts.
      const parts = new Map(
        copied.map(({ PartNumber, CopySourceRange }) => {
          const [, start, end] = range(CopySourceRange!)
          return [PartNumber!, end - start + 1]
        })
      )
      for (const { PartNumber, Body } of sent)
        parts.set(PartNumber!, (Body as Buffer).length)
      const sizes = [...parts].sort(([a], [b]) => a - b).map(([, size]) => size)
      expect(sizes.reduce((sum, size) => sum + size)).toBe(change.size)
      expect(Math.min(...sizes.slice(0, -1))).toBeGreaterThanOrEqual(5 * MiB)
      const [done] = s3.commandCalls(CompleteMultipartUploadCommand)
      expect(
        done.args[0].input.MultipartUpload!.Parts!.map(
          ({ PartNumber }) => PartNumber
        )
      ).toEqual(sizes.map((_, index) => index + 1))
    })

    it.each([
      ['one change in 3 TiB', 3, 1],
      ['changes all over 5 TiB', 5, 100],
    ])('stays within the parts S3 allows for %s', async (_name, TiB, count) => {
      const size = TiB * MiB * MiB
      const apart = Math.floor(size / count / (8 * MiB)) * 8 * MiB
      await provider.overwrite(path, {
        mimeType: 'video/mp4',
        size,
        edits: Array.from({ length: count }, (_, index) => ({
          at: (index + 0.5) * apart - 2,
          bytes: Buffer.from('abcd'),
        })),
      })
      const copied = s3
        .commandCalls(UploadPartCopyCommand)
        .map((call) => range(call.args[0].input.CopySourceRange!))
      const sent = s3.commandCalls(UploadPartCommand).length
      expect(copied.length + sent).toBeLessThanOrEqual(10_000)
      const sizes = copied.map(([, start, end]) => end - start + 1)
      expect(Math.max(...sizes)).toBeLessThanOrEqual(5 * 1024 * MiB)
      expect(sizes.reduce((sum, each) => sum + each, 0) + sent * 8 * MiB).toBe(
        size
      )
    })

    it('leaves the object as it was when S3 fails', async () => {
      s3.on(UploadPartCopyCommand).rejects(new Error('no copy'))
      await expect(provider.overwrite(path, change)).rejects.toThrow('no copy')
      expect(s3.commandCalls(AbortMultipartUploadCommand)).toHaveLength(1)
      expect(s3.commandCalls(CompleteMultipartUploadCommand)).toHaveLength(0)
    })
  })

  it.each([undefined, '2', '1'])(
    'rejects a truncated part listing that cannot advance past part 2 (marker %s)',
    async (marker) => {
      s3.on(ListPartsCommand)
        .resolvesOnce({
          Parts: [part(1), part(2)],
          IsTruncated: true,
          NextPartNumberMarker: '2',
        })
        .resolvesOnce({ IsTruncated: true, NextPartNumberMarker: marker })
        .resolves({ IsTruncated: false })
      await expect(provider.listUploadedParts(path, uploadId)).rejects.toThrow(
        'S3 returned an invalid part number marker'
      )
      expect(s3.commandCalls(ListPartsCommand)).toHaveLength(2)
    }
  )
})
