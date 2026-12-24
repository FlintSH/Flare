import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AuthenticatedUser } from '@/lib/auth/api-auth'
import { DEFAULT_PERMISSIONS } from '@/lib/permissions/catalog'
import { sameSettings } from '@/lib/uploads/choices'
import type { UploadResponse } from '@/lib/uploads/client'
import { effectiveUploadRevision } from '@/lib/uploads/effective-settings'
import { applyUploadOverrides } from '@/lib/uploads/options'
import { createUploadQueue, uploadActivity } from '@/lib/uploads/queue'
import {
  effectiveOptionsMatch,
  lookupResumeSession,
  rememberResumeSession,
} from '@/lib/uploads/resume-store'
import { mergeUploadOptions } from '@/lib/uploads/schema'
import { createUploadTray } from '@/lib/uploads/tray'

const MB = 1024 * 1024

const makeFile = (name: string, bytes = 10, type = 'image/png') =>
  new File([new Uint8Array(bytes)], name, { type })

const makeResponse = (file: File): UploadResponse => ({
  id: `id-${file.name}`,
  url: `https://flare.test/u/${file.name}`,
  pageUrl: `https://flare.test/u/${file.name}`,
  name: file.name,
  size: file.size,
  type: file.type || 'application/octet-stream',
})

describe('an upload queue changed while it uploads', () => {
  let revoked: string[]

  beforeEach(() => {
    revoked = []
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => {
      revoked.push(url)
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('skips files removed or cleared while uploading is in progress', async () => {
    const pending: Array<{ file: File; resolve: () => void }> = []
    const send = vi.fn(
      (file: File) =>
        new Promise<UploadResponse>((resolve) => {
          pending.push({ file, resolve: () => resolve(makeResponse(file)) })
        })
    )

    const queue = createUploadQueue(send)
    queue.add([makeFile('a.png'), makeFile('b.png'), makeFile('c.png')], 100)
    const keyB = queue.getState().files[1]!.key

    const batch = queue.upload({})
    await vi.waitFor(() => expect(pending).toHaveLength(1))
    expect(pending[0]!.file.name).toBe('a.png')

    // Remove b.png while a.png is still uploading
    queue.remove(keyB)
    pending.shift()!.resolve()

    await vi.waitFor(() => expect(pending).toHaveLength(1))
    expect(pending[0]!.file.name).toBe('c.png')
    pending.shift()!.resolve()

    const result = await batch
    expect(result?.uploaded.map((r) => r.name)).toEqual(['a.png', 'c.png'])
    expect(send).toHaveBeenCalledTimes(2)
    expect(queue.getState().files).toEqual([])
    expect(revoked).toHaveLength(3)
    expect(new Set(revoked).size).toBe(3)
  })

  it('stops uploading remaining files on clear() while in flight', async () => {
    const pending: Array<{ file: File; resolve: () => void }> = []
    const send = vi.fn(
      (file: File) =>
        new Promise<UploadResponse>((resolve) => {
          pending.push({ file, resolve: () => resolve(makeResponse(file)) })
        })
    )

    const queue = createUploadQueue(send)
    queue.add([makeFile('a.png'), makeFile('b.png')], 100)

    const batch = queue.upload({})
    await vi.waitFor(() => expect(pending).toHaveLength(1))
    queue.clear()
    pending.shift()!.resolve()

    const result = await batch
    expect(result?.uploaded.map((r) => r.name)).toEqual(['a.png'])
    expect(send).toHaveBeenCalledTimes(1)
    expect(revoked).toHaveLength(2)
    expect(new Set(revoked).size).toBe(2)
  })

  it('never double-revokes previews or uploads subsequent files after dispose()', async () => {
    const pending: Array<{ file: File; resolve: () => void }> = []
    const send = vi.fn(
      (file: File) =>
        new Promise<UploadResponse>((resolve) => {
          pending.push({ file, resolve: () => resolve(makeResponse(file)) })
        })
    )

    const queue = createUploadQueue(send)
    queue.add([makeFile('a.png'), makeFile('b.png')], 100)

    const batch = queue.upload({})
    await vi.waitFor(() => expect(pending).toHaveLength(1))

    queue.dispose()
    queue.dispose()
    queue.clear()
    pending.shift()!.resolve()

    const result = await batch
    expect(result?.uploaded.map((r) => r.name)).toEqual(['a.png'])
    expect(send).toHaveBeenCalledTimes(1)
    expect(revoked).toHaveLength(2)
    expect(new Set(revoked).size).toBe(2)
    expect(uploadActivity.get().uploading).toBe(false)
  })
})

describe('unfinished uploads', () => {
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

  it('resume neither with other options nor after they expired', () => {
    expect(
      effectiveOptionsMatch(
        { visibility: 'PUBLIC', password: 'secret' },
        { visibility: 'PUBLIC', hasPassword: false }
      )
    ).toBe(false)

    const future = Date.now() + 60_000
    rememberResumeSession('acct-1', {
      fingerprint: 'fp1',
      optionsDigest: 'd1',
      uploadId: 'valid-1',
      partSize: 5 * MB,
      expiresAt: future,
    })
    rememberResumeSession('acct-1', {
      fingerprint: 'fp2',
      optionsDigest: 'd2',
      uploadId: 'expired-1',
      partSize: 5 * MB,
      expiresAt: Date.now() - 1000,
    })
    expect(lookupResumeSession('acct-1', 'fp1', 'd1')?.uploadId).toBe('valid-1')
    expect(lookupResumeSession('acct-1', 'fp2', 'd2')).toBeNull()
  })

  it('never reach the next account signed in on the device', async () => {
    let resolveAcctA!: (res: UploadResponse) => void
    const tray = createUploadTray(
      () =>
        new Promise<UploadResponse>((resolve) => {
          resolveAcctA = resolve
        })
    )

    const settled: Array<{ uploaded: readonly UploadResponse[] }> = []
    tray.onSettled((event) => settled.push(event))

    tray.claim('acct-a')
    tray.add([makeFile('secret-a.png')], null, { options: {} })
    await vi.waitFor(() => expect(resolveAcctA).toBeTypeOf('function'))

    tray.claim('acct-b')

    resolveAcctA(makeResponse(makeFile('secret-a.png')))
    await new Promise((r) => setTimeout(r, 10))

    expect(settled).toEqual([])
    expect(tray.getState().files).toEqual([])
  })
})

describe('merging upload options', () => {
  const now = new Date('2026-09-13T12:00:00.000Z')

  it('mergeUploadOptions ignores undefined keys', () => {
    const merged = mergeUploadOptions(
      { expiration: 'WEEK', randomizeFileUrls: true },
      { visibility: 'PRIVATE', tagIds: ['work'] },
      {
        visibility: undefined,
        expiration: undefined,
        tagIds: undefined,
        randomizeFileUrls: undefined,
      },
      now
    )
    expect(merged.visibility).toBe('PRIVATE')
    expect(merged.expiration).toBe('WEEK')
    expect(merged.randomizeFileUrls).toBe(true)
    expect(merged.tagIds).toEqual(['work'])
    expect(merged.expiresAt).toBe('2026-09-20T12:00:00.000Z')
  })

  it('effectiveUploadRevision ignores undefined keys', () => {
    const account = {
      shareStyle: 'delivery' as const,
      randomizeFileUrls: true,
      expiration: 'WEEK' as const,
      expiryAction: 'SET_PRIVATE' as const,
    }
    const clean = effectiveUploadRevision(
      'alice',
      'p1',
      account,
      { visibility: 'PRIVATE' },
      true
    )
    const withUndefined = effectiveUploadRevision(
      'alice',
      'p1',
      account,
      {
        visibility: 'PRIVATE',
        expiration: undefined,
        tagIds: undefined,
        shareStyle: undefined,
      },
      true
    )
    expect(withUndefined).toBe(clean)
  })

  it('applyUploadOverrides ignores undefined keys for a token with fixed settings', () => {
    const fixedUser: AuthenticatedUser = {
      id: 'alice',
      storageUsed: 0,
      urlId: 'alice',
      vanityId: null,
      roles: [],
      permissions: [...DEFAULT_PERMISSIONS],
      randomizeFileUrls: false,
      credential: 'token',
      apiToken: {
        id: 'tok-1',
        scopes: ['files:upload'],
        profileId: null,
        uploadOptions: { visibility: 'PRIVATE' },
      },
    }
    const resolved = mergeUploadOptions({}, { visibility: 'PRIVATE' }, {}, now)
    const applied = applyUploadOverrides(fixedUser, resolved, {
      visibility: undefined,
      expiration: undefined,
    })
    expect(applied.visibility).toBe('PRIVATE')
    expect(applied.expiration).toBe('DISABLED')
  })

  it('sameSettings treats tagIds as sets symmetrically even with duplicates', () => {
    expect(sameSettings({ tagIds: ['a', 'a'] }, { tagIds: ['a', 'b'] })).toBe(
      false
    )
    expect(sameSettings({ tagIds: ['a', 'b'] }, { tagIds: ['a', 'a'] })).toBe(
      false
    )
    expect(sameSettings({ tagIds: ['a', 'b'] }, { tagIds: ['b', 'a'] })).toBe(
      true
    )
  })
})
