// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  profileMenu,
  useUploadOptions,
} from '@/components/upload/use-upload-options'

import { DEFAULT_ROW } from '@/lib/client/upload-settings'
import { pinnedUploadOptions } from '@/lib/uploads/choices'
import type { SavedUploadSettings } from '@/lib/uploads/saved-settings'
import { UPLOAD_DEFAULTS } from '@/lib/uploads/schema'

const harness = vi.hoisted(() => ({
  folders: {
    folders: [] as { id: string; name: string }[],
    loading: false,
    error: false,
  },
  profiles: null as null | {
    profiles: { id: string; name: string; options: object }[]
    defaultProfileId: string | null
    accountOptions: object
  },
}))

vi.mock('@/lib/auth/client', () => ({
  useSession: () => ({
    status: 'authenticated',
    data: {
      user: {
        id: 'ada',
        sessionId: 'ada-browser',
        permissions: [
          'files.upload',
          'files.share',
          'files.delete',
          'folders.manage',
          'tags.manage',
          'uploadProfiles.manage',
        ],
      },
    },
  }),
}))
vi.mock('@/hooks/use-folders', () => ({
  useFolders: () => harness.folders,
}))
vi.mock('@/hooks/use-tags', () => ({
  useTags: () => ({ tags: [], loading: false, error: false }),
}))
vi.mock('@/components/upload-profiles/profile-picker', () => ({
  useUploadProfiles: () => ({ data: harness.profiles, error: '' }),
}))

const saved = (
  effective: Partial<SavedUploadSettings['effective']> = {}
): SavedUploadSettings => ({
  effective: { ...UPLOAD_DEFAULTS, ...effective },
  account: UPLOAD_DEFAULTS,
  profile: null,
  has: { profiles: true, folders: true, tags: false },
})

const ALL = { share: true, tag: true, folder: true }

beforeEach(() => {
  harness.folders = {
    folders: [{ id: 'f1', name: 'Receipts' }],
    loading: false,
    error: false,
  }
  harness.profiles = {
    profiles: [{ id: 'pd', name: 'Default', options: { folderId: 'f1' } }],
    defaultProfileId: 'pd',
    accountOptions: {},
  }
})

describe('the Default’s folder while the folder list is unavailable', () => {
  it('pins the folder once the list names it', () => {
    const { result } = renderHook(() => useUploadOptions(saved()))
    expect(result.current.problem).toBeNull()
    expect(result.current.folders.selected?.name).toBe('Receipts')
    expect(
      pinnedUploadOptions(result.current.choices, result.current.effective, ALL)
        .folderId
    ).toBe('f1')
  })

  it('does not block the upload when the list failed to load', () => {
    harness.folders = { folders: [], loading: false, error: true }
    const { result } = renderHook(() => useUploadOptions(saved()))
    // Not "Couldn’t load folders": the upload goes ahead.
    expect(result.current.problem).toBeNull()
    expect(result.current.pending).toBe(false)
    expect(result.current.folders.missing).toBe(false)
    expect(result.current.folders.unchecked).toBe(true)
    // The server files it: the request names no folder it couldn't check.
    expect(result.current.effective.folderId).toBe('f1')
    expect(
      pinnedUploadOptions(result.current.choices, result.current.effective, ALL)
        .folderId
    ).toBeUndefined()
  })

  it('still holds a folder the request itself names', () => {
    harness.folders = { folders: [], loading: false, error: true }
    harness.profiles = {
      profiles: [],
      defaultProfileId: null,
      accountOptions: {},
    }
    // A link to Upload names the folder, so the request would too.
    const { result } = renderHook(() => useUploadOptions(saved(), { id: 'f9' }))
    expect(result.current.problem).toBe(
      'Couldn’t load folders. Refresh the page and try again.'
    )
  })

  it('treats a saved folder the loaded list lacks as gone, as uploads do', () => {
    harness.folders = { folders: [], loading: false, error: false }
    const { result } = renderHook(() => useUploadOptions(saved()))
    expect(result.current.problem).toBeNull()
    expect(result.current.effective.folderId).toBeNull()
  })
})

describe('the Profile menu on Upload and Paste', () => {
  const profile = (id: string, name: string) => ({
    id,
    name,
    options: {},
    updatedAt: '2026-12-01T00:00:00.000Z',
  })
  const blog = profile('p1', 'Blog')
  const work = profile('p2', 'Work')
  const made = profile('pd', 'Default')
  const menu = (
    choice: string | null | undefined,
    data: Parameters<typeof profileMenu>[0]['data'],
    unavailable = false
  ) => {
    const { others, value, chipValue } = profileMenu({
      choice,
      data,
      unavailable,
      savedDefaultId: null,
    })
    return {
      rows: ['Default', ...others.map(({ name }) => name)],
      value,
      chipValue,
    }
  }

  it('starts with the Default, then every profile, when no profile is the default', () => {
    expect(
      menu(undefined, { profiles: [blog, work], defaultProfileId: null })
    ).toEqual({
      rows: ['Default', 'Blog', 'Work'],
      value: DEFAULT_ROW,
      chipValue: 'Default',
    })
  })

  it('does not list the profile that holds the Default a second time', () => {
    expect(
      menu(undefined, { profiles: [blog, made, work], defaultProfileId: 'pd' })
    ).toEqual({
      rows: ['Default', 'Blog', 'Work'],
      value: DEFAULT_ROW,
      chipValue: 'Default',
    })
  })

  it('reads Default for a person’s own default profile too, without a suffix', () => {
    const shown = menu(undefined, {
      profiles: [blog, work],
      defaultProfileId: 'p2',
    })
    expect(shown).toEqual({
      rows: ['Default', 'Blog'],
      value: DEFAULT_ROW,
      chipValue: 'Default',
    })
    expect(JSON.stringify(shown)).not.toMatch(/\(default\)|No profile/)
  })

  it('names a profile that was chosen', () => {
    expect(
      menu('p1', { profiles: [blog, work], defaultProfileId: 'p2' })
    ).toMatchObject({ value: 'p1', chipValue: 'Blog' })
    // The default profile chosen by its id is the Default.
    expect(
      menu('p2', { profiles: [blog, work], defaultProfileId: 'p2' })
    ).toMatchObject({ value: DEFAULT_ROW, chipValue: 'Default' })
  })

  it('keeps a stored choice of no profile working, without a row for it', () => {
    expect(menu(null, { profiles: [blog], defaultProfileId: 'p1' })).toEqual({
      rows: ['Default'],
      value: '',
      chipValue: 'No profile',
    })
  })

  it('reads Default before the list loads, and says when it never did', () => {
    expect(menu(undefined, null)).toMatchObject({ chipValue: 'Default' })
    expect(menu(undefined, null, true)).toMatchObject({
      chipValue: 'Profiles unavailable',
    })
    // A list read before, with a refresh that failed, still names things.
    expect(
      menu('p1', { profiles: [blog], defaultProfileId: null }, true)
    ).toMatchObject({ chipValue: 'Blog' })
  })
})
