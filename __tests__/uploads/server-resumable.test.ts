import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DEFAULT_CONFIG } from '@/lib/config'
import {
  maxUploadBytes,
  maxUploadLimitBytes,
  sizeLimitBytes,
} from '@/lib/config/limits'
import { sanitizeFolderSegment } from '@/lib/folders/service'
import { HttpError } from '@/lib/http/errors'
import { LocalStorageProvider } from '@/lib/storage/providers/local'
import { formatFileSize } from '@/lib/utils/size'

describe('upload size limits (MB, GB, TB, Unlimited)', () => {
  it('supports MB, GB, TB, and unlimited per-file upload limits', () => {
    expect(sizeLimitBytes({ value: 2, unit: 'TB' })).toBe(2 * 1024 ** 4)
    expect(formatFileSize(1024 * 1024)).toBe('1.00 TB')
    expect(formatFileSize(1024 * 1024 * 1024)).toBe('1.00 PB')

    const unlimitedConfig = {
      ...DEFAULT_CONFIG,
      settings: {
        ...DEFAULT_CONFIG.settings,
        general: {
          ...DEFAULT_CONFIG.settings.general,
          storage: {
            ...DEFAULT_CONFIG.settings.general.storage,
            maxUploadSize: { value: 100, unit: 'MB', unlimited: true },
          },
        },
      },
    }
    expect(maxUploadBytes(unlimitedConfig)).toBe(Infinity)
    expect(maxUploadLimitBytes(unlimitedConfig)).toBeNull()
  })
})

describe('folder segment sanitization', () => {
  it('sanitizes slashes, control characters, reserved names, and long directory names', () => {
    expect(sanitizeFolderSegment('  Vacation 2026  ')).toBe('Vacation 2026')
    expect(sanitizeFolderSegment('..')).toBe('Folder')
    expect(sanitizeFolderSegment('.')).toBe('Folder')
    expect(sanitizeFolderSegment('a/b\\c\x00d')).toBe('a b cd')
    expect(sanitizeFolderSegment('x'.repeat(120)).length).toBe(80)
  })
})

describe('LocalStorageProvider streaming multipart & resume listing', () => {
  let prevCwd = ''
  let tempRoot = ''

  beforeEach(async () => {
    prevCwd = process.cwd()
    tempRoot = await mkdtemp(join(tmpdir(), 'flare-local-parts-'))
    process.chdir(tempRoot)
  })

  afterEach(async () => {
    process.chdir(prevCwd)
    await rm(tempRoot, { recursive: true, force: true })
  })

  it('streams parts concurrently without buffering, lists uploaded parts, and completes atomically', async () => {
    const provider = new LocalStorageProvider()
    const path = 'uploads/u1/k1/archive.bin'
    const uploadId = await provider.initializeMultipartUpload(
      path,
      'application/octet-stream'
    )

    const p1 = Buffer.from('A'.repeat(64 * 1024))
    const p2 = Buffer.from('B'.repeat(64 * 1024))
    const p3 = Buffer.from('C'.repeat(12 * 1024))

    const [r2, r1, r3] = await Promise.all([
      provider.uploadPartStream(
        path,
        uploadId,
        2,
        Readable.from([p2]),
        1024 * 1024
      ),
      provider.uploadPartStream(
        path,
        uploadId,
        1,
        Readable.from([p1]),
        1024 * 1024
      ),
      provider.uploadPartStream(
        path,
        uploadId,
        3,
        Readable.from([p3]),
        1024 * 1024
      ),
    ])

    const listed = await provider.listUploadedParts(path, uploadId)
    expect(listed).toEqual([
      { PartNumber: 1, ETag: r1.ETag, size: p1.length },
      { PartNumber: 2, ETag: r2.ETag, size: p2.length },
      { PartNumber: 3, ETag: r3.ETag, size: p3.length },
    ])

    await provider.completeMultipartUpload(path, uploadId, listed)
    expect(await provider.getFileSize(path)).toBe(
      p1.length + p2.length + p3.length
    )
    // Parts directory removed after successful completion.
    expect(await provider.listUploadedParts(path, uploadId)).toEqual([])
  })

  it('never replaces a joined file when a slower join of the same upload ends', async () => {
    const provider = new LocalStorageProvider()
    const path = 'uploads/u1/k2/joined-twice.bin'
    const uploadId = await provider.initializeMultipartUpload(
      path,
      'application/octet-stream'
    )
    const part = (n: number, text: string) =>
      provider.uploadPart(path, uploadId, n, Buffer.from(text))
    const [one, two, three] = await Promise.all([
      part(1, 'one'),
      part(2, 'two'),
      part(3, 'three'),
    ])
    const select = (...tags: { ETag: string }[]) =>
      tags.map(({ ETag }) => ({
        ETag,
        PartNumber: Number(ETag.split('-').at(-2)),
      }))

    await provider.completeMultipartUpload(path, uploadId, select(one, two))
    await Promise.all([part(1, 'one'), part(3, 'three')])
    for (const parts of [select(one, three), select(three)])
      await expect(
        provider.completeMultipartUpload(path, uploadId, parts)
      ).rejects.toMatchObject({ code: 'EEXIST' })
    expect(await provider.getFileSize(path)).toBe(6)
  })

  it('completes single-part uploads via O(1) rename and enforces part size limits', async () => {
    const provider = new LocalStorageProvider()
    const path = 'uploads/u1/k2/one-part.bin'
    const uploadId = await provider.initializeMultipartUpload(
      path,
      'application/octet-stream'
    )

    await expect(
      provider.uploadPartStream(
        path,
        uploadId,
        1,
        Readable.from([Buffer.alloc(2048)]),
        1024
      )
    ).rejects.toMatchObject({ name: 'PartSizeLimitError' })

    const body = Buffer.from('hello world single part')
    const r1 = await provider.uploadPartStream(
      path,
      uploadId,
      1,
      Readable.from([body]),
      1024
    )
    await provider.completeMultipartUpload(path, uploadId, [
      { PartNumber: 1, ETag: r1.ETag },
    ])
    expect(await provider.getFileSize(path)).toBe(body.length)
  })

  it('computes and records part sha256 while streaming local parts even with non-hash local ETags', async () => {
    vi.resetModules()
    const provider = new LocalStorageProvider()
    const fileKey = 'uploads/u1/k3/stream-hash.bin'
    const s3UploadId = await provider.initializeMultipartUpload(
      fileKey,
      'application/octet-stream'
    )
    const payload = Buffer.from('local-stream-bytes-'.repeat(4096))
    const expectedSha = createHash('sha256').update(payload).digest('hex')
    const recorded: Array<{
      part: number
      etag: string
      size: number
      sha256?: string
    }> = []

    vi.doMock('@/lib/http/access', () => ({
      requireAccount: async () => ({
        id: 'u1',
        permissions: ['files.upload'],
      }),
    }))
    vi.doMock('@/lib/database/prisma', () => ({
      prisma: {
        file: { findFirst: async () => null },
      },
    }))
    vi.doMock('@/lib/uploads/chunks', async () => {
      const actual = await vi.importActual<
        typeof import('@/lib/uploads/chunks')
      >('@/lib/uploads/chunks')
      return {
        ...actual,
        requireUploadMetadata: async () => ({
          uploadId: 'up-local-1',
          s3UploadId,
          fileKey,
          urlPath: 'u1/stream-hash.bin',
          filename: 'stream-hash.bin',
          mimeType: 'application/octet-stream',
          totalSize: payload.length,
          visibility: 'PUBLIC',
          userId: 'u1',
          lastActivity: Date.now(),
        }),
        getUploadStorage: async () => provider,
        recordUploadedPart: async (
          _user: unknown,
          _id: string,
          part: number,
          etag: string,
          size: number,
          _meta: unknown,
          sha256?: string
        ) => {
          recorded.push({ part, etag, size, sha256 })
        },
      }
    })

    const { PUT } =
      await import('@/app/api/files/chunks/[uploadId]/part/[partNumber]/route')
    const req = new Request(
      'https://flare.test/api/files/chunks/up-local-1/part/1',
      {
        method: 'PUT',
        body: payload,
      }
    )
    const res = await PUT(req, {
      params: Promise.resolve({ uploadId: 'up-local-1', partNumber: '1' }),
    })
    expect(res.status).toBe(200)
    expect(recorded).toHaveLength(1)
    expect(recorded[0]!.size).toBe(payload.length)
    expect(recorded[0]!.etag).toBe(`"${s3UploadId}-1-${payload.length}"`)
    expect(recorded[0]!.sha256).toBe(expectedSha)

    // Ensure listUploadedParts produces the identical ETag so status lookup attaches sha256.
    const listed = await provider.listUploadedParts(fileKey, s3UploadId)
    expect(listed).toEqual([
      { PartNumber: 1, ETag: recorded[0]!.etag, size: payload.length },
    ])
    vi.resetModules()
  })
})

describe('authorizeUploadRequest rate limiting', () => {
  const originalEnv = process.env.FLARE_UPLOAD_RATE_LIMIT

  afterEach(() => {
    if (originalEnv === undefined) delete process.env.FLARE_UPLOAD_RATE_LIMIT
    else process.env.FLARE_UPLOAD_RATE_LIMIT = originalEnv
    vi.resetModules()
    vi.restoreAllMocks()
  })

  it('allows 100+ rapid authenticated uploads without 429 while still throttling unauthenticated floods at 30/min', async () => {
    vi.resetModules()
    let authed = true
    vi.doMock('@/lib/http/access', () => ({
      requireAccount: async () => {
        if (!authed) throw new HttpError(401, 'Unauthorized')
        return { id: 'bulk-user', permissions: ['files.upload'] }
      },
    }))

    const { authorizeUploadRequest } = await import('@/lib/uploads/rate-limit')
    const makeReq = (ip: string) =>
      new Request('https://flare.test/api/files', {
        method: 'POST',
        headers: { 'x-real-ip': ip },
      })

    // 100 rapid authenticated uploads from one IP succeed with zero 429s.
    for (let i = 0; i < 100; i++) {
      const result = await authorizeUploadRequest(makeReq('198.51.100.201'))
      expect(result).not.toBeInstanceOf(Response)
    }

    // Unauthenticated flood from another IP is blocked after 30 failed attempts.
    authed = false
    for (let i = 0; i < 30; i++) {
      await expect(
        authorizeUploadRequest(makeReq('198.51.100.202'))
      ).rejects.toMatchObject({ status: 401 })
    }
    const blocked = await authorizeUploadRequest(makeReq('198.51.100.202'))
    expect(blocked).toBeInstanceOf(Response)
    expect((blocked as Response).status).toBe(429)

    // Optional operator FLARE_UPLOAD_RATE_LIMIT caps authenticated accounts when configured.
    authed = true
    process.env.FLARE_UPLOAD_RATE_LIMIT = '2'
    expect(
      await authorizeUploadRequest(makeReq('198.51.100.203'))
    ).not.toBeInstanceOf(Response)
    expect(
      await authorizeUploadRequest(makeReq('198.51.100.203'))
    ).not.toBeInstanceOf(Response)
    const acctBlocked = await authorizeUploadRequest(makeReq('198.51.100.203'))
    expect(acctBlocked).toBeInstanceOf(Response)
    expect((acctBlocked as Response).status).toBe(429)
  })
})
