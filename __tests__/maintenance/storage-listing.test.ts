import {
  HeadObjectCommand,
  ListMultipartUploadsCommand,
  ListObjectsV2Command,
  S3Client,
} from '@aws-sdk/client-s3'
import { mockClient } from 'aws-sdk-client-mock'
import {
  access,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { extractUserStoragePrefix } from '@/lib/maintenance/references'
import { LocalStorageProvider } from '@/lib/storage/providers/local'
import { S3StorageProvider } from '@/lib/storage/providers/s3'

describe('LocalStorageProvider maintenance listing and cleanup', () => {
  let tempDir: string
  let originalCwd: string

  beforeEach(async () => {
    originalCwd = process.cwd()
    tempDir = await mkdtemp(join(tmpdir(), 'flare-maint-local-'))
    process.chdir(tempDir)
  })

  afterEach(async () => {
    process.chdir(originalCwd)
    await rm(tempDir, { recursive: true, force: true })
  })

  it('lists uploads, excludes .models/.flare-health, rejects symlinks, and prunes empty dirs', async () => {
    const provider = new LocalStorageProvider()
    const filePath =
      'uploads/u1/12345678-1234-1234-1234-1234567890ab/sample.txt'
    await provider.uploadFile(
      Buffer.from('hello world'),
      filePath,
      'text/plain'
    )
    await mkdir(join(tempDir, 'uploads', '.models', 'pp-ocrv6-small'), {
      recursive: true,
    })
    await writeFile(
      join(tempDir, 'uploads', '.models', 'pp-ocrv6-small', 'model.onnx'),
      'weights'
    )
    await mkdir(join(tempDir, 'uploads', '.flare-health'), { recursive: true })
    await writeFile(
      join(tempDir, 'uploads', '.flare-health', 'probe.txt'),
      'probe'
    )
    await symlink('/etc/hosts', join(tempDir, 'uploads', 'evil-link.txt'))

    const oldDate = new Date(Date.now() - 48 * 60 * 60 * 1000)
    await utimes(join(tempDir, filePath), oldDate, oldDate)

    const listed = await provider.listObjects()
    expect(listed.truncated).toBe(false)
    expect(listed.skippedSymlinks).toBe(1)
    expect(listed.objects.map((item) => item.path)).toEqual([filePath])

    const linkInfo = await provider.getObjectInfo('uploads/evil-link.txt')
    expect(linkInfo?.isSymlink).toBe(true)

    const fileInfo = await provider.getObjectInfo(filePath)
    expect(fileInfo?.isSymlink).toBe(false)
    expect(fileInfo?.size).toBe(11)

    await provider.deleteFile(filePath)
    await provider.pruneEmptyDirectories(filePath)

    // UUID and user folders are pruned, while uploads/ remains intact.
    await expect(access(join(tempDir, 'uploads', 'u1'))).rejects.toThrow()
    await expect(access(join(tempDir, 'uploads'))).resolves.toBeUndefined()
  })

  it('marks listing truncated when maxObjects ceiling is reached', async () => {
    const provider = new LocalStorageProvider()
    await provider.uploadFile(
      Buffer.from('1'),
      'uploads/u1/11111111-1111-1111-1111-111111111111/a.txt',
      'text/plain'
    )
    await provider.uploadFile(
      Buffer.from('2'),
      'uploads/u1/22222222-2222-2222-2222-222222222222/b.txt',
      'text/plain'
    )

    const listed = await provider.listObjects({ maxObjects: 1 })
    expect(listed.truncated).toBe(true)
    expect(listed.objects).toHaveLength(1)
  })
})

describe('S3StorageProvider maintenance listing', () => {
  const s3Mock = mockClient(S3Client)

  beforeEach(() => {
    s3Mock.reset()
  })

  function makeProvider() {
    return new S3StorageProvider({
      bucket: 'shared-bucket',
      region: 'us-east-1',
      accessKeyId: 'test',
      secretAccessKey: 'test',
      endpoint: 'http://localhost:9000',
      forcePathStyle: true,
    })
  }

  it('separates Flare keys from unrecognized shared-bucket prefixes including UUID keys under unknown prefixes', async () => {
    const old = new Date(Date.now() - 72 * 60 * 60 * 1000)
    s3Mock.on(ListObjectsV2Command).resolves({
      IsTruncated: false,
      Contents: [
        {
          Key: 'u1/12345678-1234-1234-1234-1234567890ab/photo.png',
          Size: 1024,
          LastModified: old,
        },
        { Key: 'avatars/user-1.jpg', Size: 512, LastModified: old },
        { Key: 'legacyUser/old-file.txt', Size: 256, LastModified: old },
        { Key: '.models/clip/weights.onnx', Size: 9999, LastModified: old },
        {
          Key: 'other-app/12345678-1234-1234-1234-1234567890ab/backup.tar',
          Size: 2048,
          LastModified: old,
        },
        { Key: 'other-app/backups/db.sql', Size: 4096, LastModified: old },
        { Key: 'random-root-file.bin', Size: 128, LastModified: old },
      ],
    })

    const provider = makeProvider()
    const result = await provider.listObjects({
      knownUrlIds: new Set(['u1', 'legacyUser']),
    })

    expect(result.truncated).toBe(false)
    expect(result.objects.map((o) => o.path).sort()).toEqual([
      'uploads/avatars/user-1.jpg',
      'uploads/legacyUser/old-file.txt',
      'uploads/u1/12345678-1234-1234-1234-1234567890ab/photo.png',
    ])
    expect(result.unrecognizedPrefixes).toEqual([
      { prefix: 'other-app/', count: 2, bytes: 6144 },
      { prefix: '(bucket root)', count: 1, bytes: 128 },
    ])
  })

  it('handles NotImplemented from ListMultipartUploads gracefully', async () => {
    s3Mock
      .on(ListMultipartUploadsCommand)
      .rejects(
        Object.assign(new Error('Not implemented'), { name: 'NotImplemented' })
      )

    const provider = makeProvider()
    const result = await provider.listIncompleteMultipartUploads()
    expect(result).toEqual({ supported: false, uploads: [], truncated: false })
  })

  it('marks listing truncated when maxObjects is hit mid-page on the final S3 page', async () => {
    const old = new Date(Date.now() - 72 * 60 * 60 * 1000)
    s3Mock.on(ListObjectsV2Command).resolves({
      IsTruncated: false,
      Contents: [
        { Key: 'avatars/a.jpg', Size: 100, LastModified: old },
        { Key: 'avatars/b.jpg', Size: 100, LastModified: old },
      ],
    })
    const provider = makeProvider()
    const result = await provider.listObjects({ maxObjects: 1 })
    expect(result.truncated).toBe(true)
    expect(result.objects).toHaveLength(1)
  })

  it('filters S3 incomplete multipart uploads to Flare keys only and marks mid-page truncation', async () => {
    const old = new Date(Date.now() - 72 * 60 * 60 * 1000)
    s3Mock.on(ListMultipartUploadsCommand).resolves({
      IsTruncated: false,
      Uploads: [
        { Key: 'other-app/backup.tar', UploadId: 'other-1', Initiated: old },
        {
          Key: 'other-app/12345678-1234-1234-1234-1234567890ab/backup.tar',
          UploadId: 'other-uuid-1',
          Initiated: old,
        },
        {
          Key: 'u1/12345678-1234-1234-1234-1234567890ab/video.mp4',
          UploadId: 'flare-1',
          Initiated: old,
        },
        { Key: 'avatars/u1.jpg', UploadId: 'flare-2', Initiated: old },
      ],
    })
    const provider = makeProvider()
    const all = await provider.listIncompleteMultipartUploads({
      knownUrlIds: new Set(['u1']),
    })
    expect(all.supported).toBe(true)
    expect(all.truncated).toBe(false)
    expect(all.uploads.map((u) => u.uploadId)).toEqual(['flare-1', 'flare-2'])

    const capped = await provider.listIncompleteMultipartUploads({
      knownUrlIds: new Set(['u1']),
      maxUploads: 1,
    })
    expect(capped.truncated).toBe(true)
    expect(capped.uploads.map((u) => u.uploadId)).toEqual(['flare-1'])
  })

  it('skips active and recent S3 multipart uploads before applying maxUploads across pages', async () => {
    const recent = new Date(Date.now() - 60 * 60 * 1000)
    const old = new Date(Date.now() - 72 * 60 * 60 * 1000)
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000)

    s3Mock
      .on(ListMultipartUploadsCommand)
      .resolvesOnce({
        IsTruncated: true,
        NextKeyMarker: 'page-2',
        NextUploadIdMarker: 'up-2',
        Uploads: [
          {
            Key: 'u1/11111111-1111-1111-1111-111111111111/active.bin',
            UploadId: 'active-old',
            Initiated: old,
          },
          {
            Key: 'u1/22222222-2222-2222-2222-222222222222/recent.bin',
            UploadId: 'recent-1',
            Initiated: recent,
          },
        ],
      })
      .resolvesOnce({
        IsTruncated: false,
        Uploads: [
          {
            Key: 'u1/33333333-3333-3333-3333-333333333333/abandoned.bin',
            UploadId: 'abandoned-page-2',
            Initiated: old,
          },
        ],
      })

    const provider = makeProvider()
    const result = await provider.listIncompleteMultipartUploads({
      knownUrlIds: new Set(['u1']),
      maxUploads: 1,
      olderThan: cutoff,
      excludeUploadIds: new Set(['active-old']),
    })

    expect(result.supported).toBe(true)
    expect(result.truncated).toBe(false)
    expect(result.uploads.map((u) => u.uploadId)).toEqual(['abandoned-page-2'])
  })

  it('recognizes files under a previous urlId prefix when derived from file paths', async () => {
    const old = new Date(Date.now() - 72 * 60 * 60 * 1000)
    const oldFilePath =
      'uploads/oldHandle/12345678-1234-1234-1234-1234567890ab/archive.png'
    s3Mock.on(ListObjectsV2Command).resolves({
      IsTruncated: false,
      Contents: [
        {
          Key: 'oldHandle/12345678-1234-1234-1234-1234567890ab/archive.png',
          Size: 1024,
          LastModified: old,
        },
        {
          Key: 'newHandle/22222222-2222-2222-2222-222222222222/recent.png',
          Size: 512,
          LastModified: old,
        },
        {
          Key: 'foreign-app/33333333-3333-3333-3333-333333333333/other.bin',
          Size: 2048,
          LastModified: old,
        },
      ],
    })

    const knownUrlIds = new Set(['newHandle'])
    const historicalPrefix = extractUserStoragePrefix(oldFilePath)
    if (historicalPrefix) knownUrlIds.add(historicalPrefix)

    const provider = makeProvider()
    const result = await provider.listObjects({ knownUrlIds })

    expect(result.objects.map((o) => o.path).sort()).toEqual([
      'uploads/newHandle/22222222-2222-2222-2222-222222222222/recent.png',
      'uploads/oldHandle/12345678-1234-1234-1234-1234567890ab/archive.png',
    ])
    expect(result.unrecognizedPrefixes).toEqual([
      { prefix: 'foreign-app/', count: 1, bytes: 2048 },
    ])
  })

  it('keeps what it listed when S3 stops answering before the deadline', async () => {
    const old = new Date(Date.now() - 72 * 60 * 60 * 1000)
    const noAnswer = new Promise(() => {})
    s3Mock.on(ListObjectsV2Command).callsFake(async (input) =>
      input.ContinuationToken
        ? noAnswer
        : {
            IsTruncated: true,
            NextContinuationToken: 'page-2',
            Contents: [{ Key: 'avatars/a.jpg', Size: 100, LastModified: old }],
          }
    )
    s3Mock.on(ListMultipartUploadsCommand).callsFake(async (input) =>
      input.KeyMarker
        ? noAnswer
        : {
            IsTruncated: true,
            NextKeyMarker: 'page-2',
            Uploads: [
              { Key: 'avatars/b.jpg', UploadId: 'up-1', Initiated: old },
            ],
          }
    )

    const provider = makeProvider()
    const listed = await provider.listObjects({ deadlineMs: 100 })
    expect(listed.truncated).toBe(true)
    expect(listed.objects.map((o) => o.path)).toEqual(['uploads/avatars/a.jpg'])

    const multipart = await provider.listIncompleteMultipartUploads({
      deadlineMs: 100,
    })
    expect(multipart.supported).toBe(true)
    expect(multipart.truncated).toBe(true)
    expect(multipart.uploads.map((u) => u.uploadId)).toEqual(['up-1'])

    // Nothing listed at all is a failure, not an empty bucket.
    s3Mock.on(ListObjectsV2Command).callsFake(() => noAnswer)
    await expect(provider.listObjects({ deadlineMs: 100 })).rejects.toThrow(
      'timed out'
    )
  })

  it('returns null from getObjectInfo on missing S3 key', async () => {
    s3Mock.on(HeadObjectCommand).rejects(
      Object.assign(new Error('Not found'), {
        name: 'NotFound',
        $metadata: { httpStatusCode: 404 },
      })
    )

    const provider = makeProvider()
    const info = await provider.getObjectInfo('uploads/u1/missing.txt')
    expect(info).toBeNull()
  })
})
