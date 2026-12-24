import { describe, expect, it, vi } from 'vitest'

import { pickFolder, pickTagFrom } from '@/lib/mcp/tools/shared'

vi.mock('@/lib/database/prisma', () => ({ prisma: {} }))

const folder = (id: string, name: string, path: string) =>
  ({ id, name, path }) as Parameters<typeof pickFolder>[0][number]
const folders = [
  folder('folder-work', 'Work', 'Work'),
  folder('folder-reports', 'Reports', 'Work/Reports'),
  folder('folder-drafts', 'Drafts', 'Work/Drafts'),
  folder('folder-drafts-2', 'Drafts', 'Home/Drafts'),
]
const tags = [
  { id: 'tag-invoice', name: 'Invoice' },
  { id: 'tag-2026', name: '2026' },
] as unknown as Parameters<typeof pickTagFrom>[0]

describe('the folder an argument names', () => {
  it.each([
    ['folder-reports', 'folder-reports'],
    ['Work/Reports', 'folder-reports'],
    ['/work/reports/', 'folder-reports'],
    [' reports ', 'folder-reports'],
    ['Home/Drafts', 'folder-drafts-2'],
  ])('reads "%s" as %s', (value, id) => {
    expect(pickFolder(folders, value).id).toBe(id)
  })

  it('refuses a name several folders share, with their paths', () => {
    expect(() => pickFolder(folders, 'Drafts')).toThrow(
      'Several folders are called "Drafts": Work/Drafts, Home/Drafts. Use the full path or the folder ID.'
    )
  })

  it('refuses a folder that is not there', () => {
    expect(() => pickFolder(folders, 'Elsewhere')).toThrow(
      'No folder matches "Elsewhere". Call list_folders to see the folders and their paths.'
    )
  })
})

describe('the tag an argument names', () => {
  it.each([
    ['tag-invoice', 'tag-invoice'],
    ['Invoice', 'tag-invoice'],
    [' invoice ', 'tag-invoice'],
  ])('reads "%s" as %s', (value, id) => {
    expect(pickTagFrom(tags, value).id).toBe(id)
  })

  it('refuses a tag that is not there', () => {
    expect(() => pickTagFrom(tags, 'Missing')).toThrow(
      'No tag matches "Missing". Call list_tags to see the tags.'
    )
  })
})
