import {
  CompleteMultipartUploadCommand,
  ListPartsCommand,
  S3Client,
} from '@aws-sdk/client-s3'
import { mockClient } from 'aws-sdk-client-mock'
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
