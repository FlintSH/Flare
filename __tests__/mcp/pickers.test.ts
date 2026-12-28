import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  accountFolders,
  filesById,
  moderatedFile,
  pickFolder,
  pickNamed,
} from '@/lib/mcp/tools/shared'

import { principalFor } from './harness'

const mocks = vi.hoisted(() => ({
  listFolders: vi.fn(),
  findFile: vi.fn(),
  findManyFiles: vi.fn(),
}))
vi.mock('@/lib/database/prisma', () => ({
  prisma: { file: { findMany: mocks.findManyFiles } },
}))
vi.mock('@/lib/folders/service', () => ({
  listFolders: mocks.listFolders,
}))
vi.mock('@/lib/files/delivery', () => ({
  findFile: mocks.findFile,
}))

beforeEach(() => {
  vi.clearAllMocks()
})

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
]
const pickTag = (value: string) => pickNamed('tag', 'list_tags', tags, value)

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

  it('prefers an ID over a folder named like it', () => {
    const named = [folder('folder-other', 'folder-work', 'folder-work')]
    expect(pickFolder([...named, ...folders], 'folder-work').id).toBe(
      'folder-work'
    )
  })

  it('refuses a name several folders share, with their paths', () => {
    expect(() => pickFolder(folders, 'Drafts')).toThrow(
      'Several folders are called "Drafts": Work/Drafts, Home/Drafts. Use the full path or the folder ID.'
    )
  })

  it('refuses a folder that is not there', () => {
    expect(() => pickFolder(folders, 'Elsewhere')).toThrow(
      'No folder matches "Elsewhere". Call list_folders to see the folders.'
    )
  })
})

describe('the tag an argument names', () => {
  it.each([
    ['tag-invoice', 'tag-invoice'],
    ['Invoice', 'tag-invoice'],
    [' invoice ', 'tag-invoice'],
  ])('reads "%s" as %s', (value, id) => {
    expect(pickTag(value).id).toBe(id)
  })

  it('refuses a tag that is not there', () => {
    expect(() => pickTag('Missing')).toThrow(
      'No tag matches "Missing". Call list_tags to see the tags.'
    )
  })
})

describe('accountFolders', () => {
  it('builds paths iteratively for a deep folder tree without overflowing the call stack', async () => {
    const depth = 15_000
    mocks.listFolders.mockResolvedValue(
      Array.from({ length: depth }, (_, i) => ({
        id: `f-${i}`,
        name: `n${i}`,
        parentId: i === 0 ? null : `f-${i - 1}`,
        fileCount: 0,
        shareToken: null,
      }))
    )
    const result = await accountFolders('owner')
    expect(result).toHaveLength(depth)
    const deepest = result.find((entry) => entry.id === `f-${depth - 1}`)!
    expect(deepest.path.startsWith('n0/n1/n2/')).toBe(true)
    expect(deepest.path.endsWith(`/n${depth - 1}`)).toBe(true)
  })

  it('terminates cleanly on a parent cycle', async () => {
    mocks.listFolders.mockResolvedValue([
      { id: 'a', name: 'A', parentId: 'b', fileCount: 0, shareToken: null },
      { id: 'b', name: 'B', parentId: 'a', fileCount: 0, shareToken: null },
    ])
    const result = await accountFolders('owner')
    expect(result).toHaveLength(2)
    expect(result.every((entry) => entry.path.length > 0)).toBe(true)
  })
})

describe('filesById and moderatedFile hardening', () => {
  it('filters NUL-containing IDs before querying Prisma', async () => {
    mocks.findManyFiles.mockResolvedValue([{ id: 'f1', name: 'one.txt' }])
    const { unique, found } = await filesById('owner', ['f1', 'bad\0id'])
    expect(unique).toEqual(['f1', 'bad\0id'])
    expect(mocks.findManyFiles).toHaveBeenCalledExactlyOnceWith({
      where: { id: { in: ['f1'] }, userId: 'owner' },
      select: { id: true, name: true },
    })
    expect(found.has('f1')).toBe(true)
    expect(found.has('bad\0id')).toBe(false)
  })

  it('selects uploadOptions in moderatedFile so expired public files are treated as PRIVATE', async () => {
    mocks.findFile.mockResolvedValue({
      id: 'f1',
      userId: 'sam',
      visibility: 'PUBLIC',
      password: null,
      uploadOptions: { expiresAt: '2020-01-01T00:00:00.000Z' },
    })
    const mod = principalFor(
      { scopes: ['admin:content'], permissions: ['content.read'] },
      { id: 'moderator' }
    )
    const file = await moderatedFile(mod, 'sam', 'f1', {
      id: true,
      userId: true,
      visibility: true,
    })
    expect(mocks.findFile).toHaveBeenCalledWith(
      { id: 'f1' },
      expect.objectContaining({ uploadOptions: true })
    )
    expect(file.visibility).toBe('PRIVATE')
  })
})
