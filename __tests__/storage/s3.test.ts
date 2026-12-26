import { Readable } from 'node:stream'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { S3StorageProvider } from '@/lib/storage/providers/s3'
import { TYPE_CHECK_BYTES } from '@/lib/uploads/defaults'

import { createInMemoryS3 } from './helpers/in-memory-s3'
import { runStorageProviderContract } from './provider-contract'

// The in-memory backend replaces every S3Client's requests, so it must be gone
// before the real-endpoint run below starts. Unique per-test paths keep tests
// isolated.
describe('in-memory S3 backend', () => {
  let s3: ReturnType<typeof createInMemoryS3>
  beforeAll(() => {
    s3 = createInMemoryS3()
  })
  afterAll(() => {
    s3.restore()
  })

  const newProvider = () =>
    new S3StorageProvider({
      bucket: 'test-bucket',
      region: 'us-east-1',
      accessKeyId: 'test',
      secretAccessKey: 'test',
      endpoint: 'http://localhost:9000',
      forcePathStyle: true,
    })

  runStorageProviderContract('s3 (in-memory)', async () => ({
    provider: newProvider(),
    prefix: 'uploads/contract',
  }))

  it.each([
    ['nothing', []],
    ['a short file', [10]],
    ['many small chunks', Array<number>(50).fill(100)],
    ['one large chunk', [70_000]],
  ])('hands back the first bytes of %s', async (_name, chunks) => {
    const sent = chunks.map((length, i) => Buffer.alloc(length, i + 1))
    const path = 'uploads/head/file.bin'
    const { size, head } = await newProvider().uploadStream(
      Readable.from(sent),
      path,
      'application/octet-stream'
    )
    const all = Buffer.concat(sent)
    expect(size).toBe(all.length)
    expect(head).toEqual(all.subarray(0, TYPE_CHECK_BYTES))
  })
})

// Opt-in run against a real S3-compatible endpoint (AWS, MinIO, etc.). Set the
// TEST_S3_* env vars to enable; this validates the full path including
// multipart uploads. Example:
//   TEST_S3_ENDPOINT=http://localhost:9000 TEST_S3_BUCKET=flare-test \
//   TEST_S3_REGION=us-east-1 TEST_S3_ACCESS_KEY=... TEST_S3_SECRET_KEY=... \
//   TEST_S3_FORCE_PATH_STYLE=true bun x vitest run __tests__/storage/s3.test.ts
const realS3Configured = Boolean(
  process.env.TEST_S3_BUCKET &&
  process.env.TEST_S3_REGION &&
  process.env.TEST_S3_ACCESS_KEY &&
  process.env.TEST_S3_SECRET_KEY
)

if (realS3Configured) {
  runStorageProviderContract('s3 (real endpoint)', async () => {
    const provider = new S3StorageProvider({
      bucket: process.env.TEST_S3_BUCKET as string,
      region: process.env.TEST_S3_REGION as string,
      accessKeyId: process.env.TEST_S3_ACCESS_KEY as string,
      secretAccessKey: process.env.TEST_S3_SECRET_KEY as string,
      endpoint: process.env.TEST_S3_ENDPOINT || undefined,
      forcePathStyle: process.env.TEST_S3_FORCE_PATH_STYLE === 'true',
    })

    return {
      provider,
      // Its own prefix in a test bucket, so nothing needs tearing down.
      prefix: `uploads/contract-${Date.now()}`,
    }
  })
}
