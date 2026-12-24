import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AuthenticatedUser } from '@/lib/auth/api-auth'
import { DEFAULT_PERMISSIONS } from '@/lib/permissions/catalog'
import { sameSettings } from '@/lib/uploads/choices'
import type { UploadResponse } from '@/lib/uploads/client'
import { effectiveUploadRevision } from '@/lib/uploads/effective-settings'
import { applyUploadOverrides } from '@/lib/uploads/options'
import {
  lookupResumeSession,
  rememberResumeSession,
  resumeOptionsDigest,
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
      resumeOptionsDigest({ visibility: 'PUBLIC', password: 'secret' })
    ).toBeNull()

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
