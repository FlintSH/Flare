import { createElement } from 'react'

import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { QuickUploadSummary } from '@/components/dashboard/global-drop-zone'

import { quickUploadOptions } from '@/lib/uploads/choices'
import { UPLOAD_DEFAULTS } from '@/lib/uploads/defaults'
import type { SavedUploadSettings } from '@/lib/uploads/saved-settings'

const folders = vi.hoisted(() => ({
  list: [] as { id: string; name: string }[],
  loading: false,
  reads: 0,
}))

vi.mock('@/hooks/use-folders', () => ({
  useFolders: () => {
    folders.reads += 1
    return { folders: folders.list, loading: folders.loading, error: null }
  },
}))

const tags = vi.hoisted(() => ({
  list: [] as { id: string; name: string }[],
  reads: 0,
}))

vi.mock('@/hooks/use-tags', () => ({
  useTags: () => {
    tags.reads += 1
    return { tags: tags.list, loading: false, error: null }
  },
}))

const saved = (
  settings: Partial<SavedUploadSettings['effective']> = {},
  profile: SavedUploadSettings['profile'] = null
): SavedUploadSettings => ({
  effective: { ...UPLOAD_DEFAULTS, ...settings },
  account: UPLOAD_DEFAULTS,
  profile,
  has: { profiles: !!profile, folders: true, tags: false },
})

const line = (
  settings: SavedUploadSettings | null,
  folderId: string | null = null,
  canShare = true
) =>
  renderToStaticMarkup(
    createElement(QuickUploadSummary, { saved: settings, canShare, folderId })
  )

beforeEach(() => {
  folders.list = [
    { id: 'f1', name: 'Receipts' },
    { id: 'f2', name: 'Projects' },
  ]
  folders.loading = false
  folders.reads = 0
  tags.list = [
    { id: 'a', name: 'wip' },
    { id: 'b', name: 'blog' },
    { id: 'c', name: 'travel' },
  ]
  tags.reads = 0
})

describe('what a drop or a paste sends', () => {
  it('names a folder only when one is open in Files', () => {
    // Nothing sent leaves the folder to the saved settings.
    expect(quickUploadOptions(null)).toEqual({})
    expect(quickUploadOptions('f2')).toEqual({ folderId: 'f2' })
  })
})

describe('the line that says what dropped or pasted files get', () => {
  it('says Unfiled when the saved settings name no folder', () => {
    expect(line(saved())).toBe('Public · Never expires · Unfiled')
    // Nothing to name, so neither list is read.
    expect(folders.reads).toBe(0)
    expect(tags.reads).toBe(0)
  })

  it('names the folder the Default files uploads into, and its tags', () => {
    expect(line(saved({ folderId: 'f1', tagIds: ['a', 'b'] }))).toBe(
      'Public · Never expires · into Receipts · blog, wip'
    )
    expect(line(saved({ tagIds: ['a', 'b', 'c'] }))).toBe(
      'Public · Never expires · Unfiled · blog, travel and 1 more'
    )
  })

  it('counts the tags until their names are in', () => {
    tags.list = []
    expect(line(saved({ tagIds: ['a', 'b'] }))).toBe(
      'Public · Never expires · Unfiled · 2 tags'
    )
  })

  it('names the folder open in Files over the one the Default names', () => {
    expect(line(saved({ folderId: 'f1' }), 'f2')).toBe(
      'Public · Never expires · into Projects'
    )
    expect(line(saved(), 'f2')).toBe('Public · Never expires · into Projects')
  })

  it('treats a saved folder that is gone as no folder, as uploads do', () => {
    expect(line(saved({ folderId: 'deleted' }))).toBe(
      'Public · Never expires · Unfiled'
    )
  })

  it('does not call a folder gone while the folder list is loading', () => {
    folders.list = []
    folders.loading = true
    expect(line(saved({ folderId: 'f1' }))).toBe(
      'Public · Never expires · into a folder'
    )
  })

  it('says private for a role that cannot share', () => {
    expect(line(saved(), null, false)).toBe('Private · Never expires · Unfiled')
  })

  it('names a default profile that has a name of its own', () => {
    expect(
      line(saved({ visibility: 'PRIVATE' }, { id: 'p1', name: 'Work' }))
    ).toBe('Private · Never expires · Unfiled · Work profile')
    expect(
      line(saved({ visibility: 'PRIVATE' }, { id: 'p1', name: 'Default' }))
    ).toBe('Private · Never expires · Unfiled')
  })

  it('claims only the open folder until the settings are in', () => {
    expect(line(null)).toBe(' ')
    expect(line(null, 'f2')).toBe('into Projects')
    expect(line(null, 'unknown')).toBe('into this folder')
  })
})
