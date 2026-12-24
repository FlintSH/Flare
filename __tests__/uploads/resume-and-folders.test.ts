import { POST as ensureFoldersRoute } from '@/app/api/folders/ensure/route'
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ingestUploadItems, releaseHeldUploadItems } from '@/lib/uploads/ingest'
import {
  clearAccountResumeSessions,
  fingerprintFile,
  forgetResumeSession,
  lookupResumeSession,
  md5Hex,
  rememberResumeSession,
  resumeOptionsDigest,
  sha256Hex,
  verifyResumedPart,
} from '@/lib/uploads/resume-store'
import { createUploadTray } from '@/lib/uploads/tray'

const routeMocks = vi.hoisted(() => ({
  requireAccount: vi.fn(),
  ensureFolderPaths: vi.fn(),
  apiRequest: vi.fn(),
}))

vi.mock('@/lib/http/access', () => ({
  requireAccount: routeMocks.requireAccount,
}))
vi.mock('@/lib/folders/service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/folders/service')>()),
  ensureFolderPaths: routeMocks.ensureFolderPaths,
}))
vi.mock('@/lib/client/request', () => ({
  apiRequest: routeMocks.apiRequest,
}))

describe('resume store', () => {
  const store = new Map<string, string>()

  beforeEach(() => {
    store.clear()
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v)
        },
        removeItem: (k: string) => {
          store.delete(k)
        },
      },
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('fingerprints files consistently and never persists password-protected uploads', async () => {
    const a = new File([new Uint8Array([1, 2, 3, 4])], 'movie.mkv', {
      lastModified: 1700000000000,
    })
    const b = new File([new Uint8Array([1, 2, 3, 4])], 'movie.mkv', {
      lastModified: 1700000000000,
    })
    const c = new File([new Uint8Array([9, 8, 7, 6])], 'movie.mkv', {
      lastModified: 1700000000000,
    })

    const fpA = await fingerprintFile(a)
    const fpB = await fingerprintFile(b)
    const fpC = await fingerprintFile(c)
    expect(fpA).toBe(fpB)
    expect(fpA).not.toBe(fpC)

    expect(
      resumeOptionsDigest({ visibility: 'PUBLIC', password: 'secret password' })
    ).toBeNull()
    // Implicit visibility (e.g. global drop relying on mutable server Default) never persists.
    expect(resumeOptionsDigest({})).toBeNull()
    expect(resumeOptionsDigest({ folderId: 'f1' })).toBeNull()
    const digest = resumeOptionsDigest({
      visibility: 'PRIVATE',
      folderId: 'f1',
    })
    expect(digest).toBeTruthy()

    rememberResumeSession('user-1', {
      fingerprint: fpA,
      optionsDigest: digest!,
      uploadId: 'up-123',
      partSize: 8 * 1024 * 1024,
      expiresAt: Date.now() + 60_000,
    })

    expect(lookupResumeSession('user-1', fpA, digest!)).toMatchObject({
      uploadId: 'up-123',
      partSize: 8 * 1024 * 1024,
    })
    expect(lookupResumeSession('user-2', fpA, digest!)).toBeNull()
    const shared = resumeOptionsDigest({ visibility: 'PUBLIC', folderId: 'f1' })
    expect(lookupResumeSession('user-1', fpA, shared!)).toBeNull()

    forgetResumeSession('user-1', 'up-123')
    expect(lookupResumeSession('user-1', fpA, digest!)).toBeNull()

    rememberResumeSession('user-1', {
      fingerprint: fpA,
      optionsDigest: digest!,
      uploadId: 'up-456',
      partSize: 8 * 1024 * 1024,
      expiresAt: Date.now() + 60_000,
    })
    clearAccountResumeSessions('user-1')
    expect(lookupResumeSession('user-1', fpA, digest!)).toBeNull()
  })

  it('tells an explicit Unfiled from a folder left to the profile', () => {
    const digest = (options: { folderId?: null; profileId?: null }) =>
      resumeOptionsDigest({ visibility: 'PUBLIC', ...options })
    expect(digest({ folderId: null })).not.toBe(digest({}))
    expect(digest({ profileId: null })).not.toBe(digest({}))
  })

  it('hashes the RFC 1321 test values', () => {
    const md5 = (text: string) => md5Hex(new TextEncoder().encode(text))
    expect(md5('')).toBe('d41d8cd98f00b204e9800998ecf8427e')
    expect(md5('abc')).toBe('900150983cd24fb0d6963f7d28e17f72')
    expect(md5('1234567890'.repeat(8))).toBe('57edf4a22be3c955ac49da2e2107b67a')
  })

  it('verifies resumed parts cryptographically', async () => {
    const payload = new Uint8Array([10, 20, 30, 40, 50, 60, 70, 80])
    const modified = new Uint8Array([10, 20, 30, 99, 50, 60, 70, 80])
    const sha = await sha256Hex(payload)
    const md5 = md5Hex(payload)

    expect(
      await verifyResumedPart(new Blob([payload]), {
        ETag: `"${sha}"`,
        size: payload.length,
      })
    ).toBe(true)
    expect(
      await verifyResumedPart(new Blob([modified]), {
        ETag: `"${sha}"`,
        size: payload.length,
      })
    ).toBe(false)
    expect(
      await verifyResumedPart(new Blob([payload]), {
        ETag: `"${md5}"`,
        size: payload.length,
      })
    ).toBe(true)
    expect(
      await verifyResumedPart(new Blob([modified]), {
        ETag: `"${md5}"`,
        size: payload.length,
      })
    ).toBe(false)
    // Opaque SSE-KMS ETag without server-recorded sha256 fails closed.
    expect(
      await verifyResumedPart(new Blob([payload]), {
        ETag: '"opaque-kms-etag-1"',
        size: payload.length,
      })
    ).toBe(false)
    // With server-recorded sha256, opaque ETag passes only for matching bytes.
    expect(
      await verifyResumedPart(new Blob([payload]), {
        ETag: '"opaque-kms-etag-1"',
        size: payload.length,
        sha256: sha,
      })
    ).toBe(true)
  })
})

describe('SHA-256 on plain HTTP', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each([0, 3, 55, 56, 64, 1_100_003])(
    'matches the server’s for %i bytes',
    async (length) => {
      const bytes = Uint8Array.from({ length }, (_, i) => (i * 167) >>> 3)
      const expected = createHash('sha256').update(bytes).digest('hex')
      expect(await sha256Hex(bytes)).toBe(expected)
      vi.stubGlobal('crypto', {})
      expect(await sha256Hex(bytes)).toBe(expected)
    }
  )
})

describe('POST /api/folders/ensure route', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    routeMocks.requireAccount.mockResolvedValue({
      id: 'owner-1',
      permissions: ['folders.manage'],
    })
  })

  it('validates paths and delegates to ensureFolderPaths', async () => {
    routeMocks.ensureFolderPaths.mockResolvedValue({
      folders: {
        Trip: {
          id: 'f-trip',
          name: 'Trip',
          parentId: null,
          shareToken: null,
          fileCount: 0,
        },
        'Trip/Day 1': {
          id: 'f-day1',
          name: 'Day 1',
          parentId: 'f-trip',
          shareToken: null,
          fileCount: 0,
        },
      },
    })

    const res = await ensureFoldersRoute(
      new Request('https://flare.test/api/folders/ensure', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          parentId: null,
          paths: [['Trip'], ['Trip', 'Day 1']],
        }),
      })
    )
    expect(res.status).toBe(200)
    expect((await res.json()).data.folders['Trip/Day 1'].id).toBe('f-day1')
    expect(routeMocks.ensureFolderPaths).toHaveBeenCalledWith('owner-1', {
      parentId: null,
      paths: [['Trip'], ['Trip', 'Day 1']],
    })
  })

  it('rejects empty or invalid path batches with 400', async () => {
    const res = await ensureFoldersRoute(
      new Request('https://flare.test/api/folders/ensure', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parentId: null, paths: [] }),
      })
    )
    expect(res.status).toBe(400)
    expect(routeMocks.ensureFolderPaths).not.toHaveBeenCalled()
  })
})

describe('ingestUploadItems folder tree preservation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('creates nested folders atomically and maps each file to its exact subfolder', async () => {
    routeMocks.apiRequest.mockResolvedValue({
      folders: {
        Photos: {
          id: 'f-root',
          name: 'Photos',
          parentId: null,
          shareToken: null,
          fileCount: 0,
        },
        'Photos/2026': {
          id: 'f-2026',
          name: '2026',
          parentId: 'f-root',
          shareToken: null,
          fileCount: 0,
        },
      },
    })

    const sentOptions: Array<{ name: string; folderId?: string | null }> = []
    const tray = createUploadTray(async (file, options) => {
      sentOptions.push({ name: file.name, folderId: options.folderId })
      return {
        id: `id-${file.name}`,
        url: `https://flare.test/u/${file.name}`,
        pageUrl: `https://flare.test/u/${file.name}`,
        name: file.name,
        size: file.size,
        type: file.type || 'application/octet-stream',
      }
    })

    const result = await ingestUploadItems({
      items: [
        {
          file: new File(['a'], 'cover.png'),
          relativePath: 'Photos/cover.png',
        },
        {
          file: new File(['b'], 'shot.png'),
          relativePath: 'Photos/2026/shot.png',
        },
      ],
      tray,
      maxSize: null,
      settings: {
        options: { visibility: 'PUBLIC' },
        outcome: {
          visibility: 'PUBLIC',
          expires: null,
          password: false,
          folder: null,
        },
      },
      canCreateFolders: true,
      baseFolderId: null,
    })

    expect(result).toEqual({
      refused: 0,
      folderError: null,
      createdFolders: true,
    })
    await vi.waitFor(() =>
      expect(tray.getState().files.every((f) => f.status === 'done')).toBe(true)
    )
    expect(tray.getState().batchRootFolder).toEqual({
      id: 'f-root',
      name: 'Photos',
    })
    expect(sentOptions).toEqual(
      expect.arrayContaining([
        { name: 'cover.png', folderId: 'f-root' },
        { name: 'shot.png', folderId: 'f-2026' },
      ])
    )
  })

  it('falls back gracefully to flat upload when folder creation fails', async () => {
    routeMocks.apiRequest.mockRejectedValue(new Error('Folder server down'))
    const tray = createUploadTray(async (file) => ({
      id: `id-${file.name}`,
      url: `https://flare.test/u/${file.name}`,
      pageUrl: `https://flare.test/u/${file.name}`,
      name: file.name,
      size: file.size,
      type: 'text/plain',
    }))

    const result = await ingestUploadItems({
      items: [{ file: new File(['a'], 'a.txt'), relativePath: 'Box/a.txt' }],
      tray,
      maxSize: null,
      settings: { options: { folderId: null } },
      canCreateFolders: true,
      baseFolderId: null,
    })

    expect(result.folderError).toBe('Folder server down')
    expect(result.createdFolders).toBe(false)
    await vi.waitFor(() =>
      expect(tray.getState().files[0]!.status).toBe('done')
    )
  })

  it('resolves nested folders when releasing held folder uploads', async () => {
    routeMocks.apiRequest.mockResolvedValue({
      folders: {
        Archive: {
          id: 'f-arch',
          name: 'Archive',
          parentId: null,
          shareToken: null,
          fileCount: 0,
        },
        'Archive/Nested': {
          id: 'f-nested',
          name: 'Nested',
          parentId: 'f-arch',
          shareToken: null,
          fileCount: 0,
        },
      },
    })

    const sent: Array<{ name: string; folderId?: string | null }> = []
    const tray = createUploadTray(async (file, options) => {
      sent.push({ name: file.name, folderId: options.folderId })
      return {
        id: `id-${file.name}`,
        url: `https://flare.test/u/${file.name}`,
        pageUrl: `https://flare.test/u/${file.name}`,
        name: file.name,
        size: file.size,
        type: 'text/plain',
      }
    })

    await ingestUploadItems({
      items: [
        {
          file: new File(['hello'], 'doc.txt'),
          relativePath: 'Archive/Nested/doc.txt',
        },
      ],
      tray,
      maxSize: null,
      settings: { held: 'Checking the folder…' },
      canCreateFolders: true,
      baseFolderId: null,
    })

    expect(routeMocks.apiRequest).not.toHaveBeenCalled()
    expect(tray.getState().files[0]!.status).toBe('held')

    const released = await releaseHeldUploadItems({
      tray,
      settings: {
        options: { visibility: 'PRIVATE', folderId: null },
        outcome: {
          visibility: 'PRIVATE',
          expires: null,
          password: false,
          folder: null,
        },
      },
      canCreateFolders: true,
      baseFolderId: null,
    })

    expect(released).toEqual({ folderError: null, createdFolders: true })
    await vi.waitFor(() =>
      expect(tray.getState().files[0]!.status).toBe('done')
    )
    expect(sent).toEqual([{ name: 'doc.txt', folderId: 'f-nested' }])
    expect(tray.getState().batchRootFolder).toEqual({
      id: 'f-arch',
      name: 'Archive',
    })
  })
})
