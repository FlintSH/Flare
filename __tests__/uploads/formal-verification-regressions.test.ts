import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AuthenticatedUser } from '@/lib/auth/api-auth'
import type { FlareConfig } from '@/lib/config'
import { DEFAULT_PERMISSIONS } from '@/lib/permissions/catalog'
import { assertFits, uploadCapacity } from '@/lib/uploads/capacity'
import { sameSettings } from '@/lib/uploads/choices'
import type { UploadResponse } from '@/lib/uploads/client'
import { pasteBelongsElsewhere } from '@/lib/uploads/clipboard'
import { effectiveUploadRevision } from '@/lib/uploads/effective-settings'
import { applyUploadOverrides } from '@/lib/uploads/options'
import { createUploadQueue, uploadActivity } from '@/lib/uploads/queue'
import {
  effectiveOptionsMatch,
  lookupResumeSession,
  rememberResumeSession,
  resumeOptionsDigest,
} from '@/lib/uploads/resume-store'
import { mergeUploadOptions } from '@/lib/uploads/schema'
import { createSpeedMeter } from '@/lib/uploads/speed'
import { createUploadTray } from '@/lib/uploads/tray'

const MB = 1024 * 1024

function makeConfig(quotaMb = 1, maxUploadMb = 2, unlimited = false) {
  return {
    settings: {
      general: {
        storage: {
          maxUploadSize: { value: maxUploadMb, unit: 'MB', unlimited },
          quotas: { enabled: true, default: { value: quotaMb, unit: 'MB' } },
        },
      },
    },
  } as unknown as FlareConfig
}

const member = { permissions: ['files.upload'] }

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

describe('capacity & quota boundary invariants (Bugs 2A & 2B)', () => {
  it('rejects NaN, negative, negative-offset batch, and Infinity sizes', () => {
    const cap = uploadCapacity(makeConfig(1, 2), member, 0)
    expect(() => assertFits(cap, Number.NaN)).toThrow(
      expect.objectContaining({ status: 400 })
    )
    expect(() => assertFits(cap, [Number.NaN, 10])).toThrow(
      expect.objectContaining({ status: 400 })
    )
    expect(() => assertFits(cap, -1)).toThrow(
      expect.objectContaining({ status: 400 })
    )
    expect(() => assertFits(cap, [MB, MB, -MB])).toThrow(
      expect.objectContaining({ status: 400 })
    )
    const unlimitedCap = uploadCapacity(
      makeConfig(1, 2, true),
      { permissions: ['quotas.bypass'] },
      0
    )
    expect(() => assertFits(unlimitedCap, Number.POSITIVE_INFINITY)).toThrow(
      expect.objectContaining({ status: 400 })
    )
  })

  it('fails closed on NaN capacity/usedMb and never inflates quota on negative usedMb', () => {
    const cfg = makeConfig(1, 2)
    const nanUsed = uploadCapacity(cfg, member, Number.NaN)
    expect(() => assertFits(nanUsed, 1)).toThrow(
      expect.objectContaining({ status: 413 })
    )
    expect(() =>
      assertFits({ fileBytes: Number.NaN, quotaBytes: MB }, 1)
    ).toThrow(expect.objectContaining({ status: 413 }))
    expect(() =>
      assertFits({ fileBytes: MB, quotaBytes: Number.NaN }, 1)
    ).toThrow(expect.objectContaining({ status: 413 }))

    const negUsed = uploadCapacity(cfg, member, -5)
    expect(negUsed.quotaBytes).toBe(MB)
  })
})

describe('upload queue mid-flight removal, clear, and dispose invariants (Bugs 3A & 3B)', () => {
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

    // Next upload must be c.png — b.png must NEVER be uploaded!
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

describe('resume store, clipboard, speed meter, and tray claim invariants (Bugs 3C-3F)', () => {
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

  it('rejects password options against passwordless sessions, Invalid Date, and expired/corrupt entries (Bug 3C)', () => {
    expect(
      effectiveOptionsMatch(
        { visibility: 'PUBLIC', password: 'secret' },
        { visibility: 'PUBLIC', hasPassword: false }
      )
    ).toBe(false)

    const invalidDate = new Date(Number.NaN)
    expect(
      resumeOptionsDigest({ visibility: 'PUBLIC', expiresAt: invalidDate })
    ).toBeNull()
    expect(
      effectiveOptionsMatch(
        { visibility: 'PUBLIC', expiresAt: invalidDate },
        { visibility: 'PUBLIC', expiresAt: null, hasPassword: false }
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
    // Invalid / expired sessions must not be stored
    rememberResumeSession('acct-1', {
      fingerprint: 'fp2',
      optionsDigest: 'd2',
      uploadId: 'expired-1',
      partSize: 5 * MB,
      expiresAt: Date.now() - 1000,
    })
    rememberResumeSession('acct-1', {
      fingerprint: 'fp3',
      optionsDigest: 'd3',
      uploadId: 'zero-part',
      partSize: 0,
      expiresAt: future,
    })
    expect(lookupResumeSession('acct-1', 'fp1', 'd1')?.uploadId).toBe('valid-1')
    expect(lookupResumeSession('acct-1', 'fp2', 'd2')).toBeNull()
    expect(lookupResumeSession('acct-1', 'fp3', 'd3')).toBeNull()
  })

  it('pasteBelongsElsewhere does not throw when global Element is undefined (Bug 3D)', () => {
    const originalElement = globalThis.Element
    vi.stubGlobal('Element', undefined)
    try {
      expect(pasteBelongsElsewhere(null)).toBe(false)
    } finally {
      vi.stubGlobal('Element', originalElement)
    }
  })

  it('createSpeedMeter ignores NaN/negative bytes and resets on clock regression (Bug 3E)', () => {
    let t = 1000
    const meter = createSpeedMeter(() => t)
    expect(meter(0)).toBeNull()
    t = 2000
    expect(meter(Number.NaN)).toBeNull()
    expect(meter(-50)).toBeNull()
    t = 500 // clock step backwards
    expect(meter(500)).toBeNull()
    t = 1500
    expect(meter(1500)).toBe(1000)
  })

  it('tray.claim fences in-flight completion callbacks so Account A responses never leak to Account B (Bug 3F)', async () => {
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

    // Switch account while Account A's request is in flight on the wire
    tray.claim('acct-b')

    // Account A's network response arrives late after claim('acct-b')
    resolveAcctA(makeResponse(makeFile('secret-a.png')))
    await new Promise((r) => setTimeout(r, 10))

    expect(settled).toEqual([])
    expect(tray.getState().files).toEqual([])
  })
})

describe('profiles, effective settings, options & choices invariants (Bugs 4A-4E)', () => {
  const now = new Date('2026-09-13T12:00:00.000Z')

  it('mergeUploadOptions ignores explicit undefined keys instead of clobbering defaults or crashing (Bug 4A)', () => {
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

  it('effectiveUploadRevision produces identical hashes regardless of explicit undefined properties (Bug 4B)', () => {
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

  it('applyUploadOverrides on a fixed token ignores explicit undefined properties (Bug 4C)', () => {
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

  it('sameSettings treats tagIds as sets symmetrically even with duplicates (Bug 4E)', () => {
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
