import { beforeEach, describe, expect, it, vi } from 'vitest'

import { folderNameSchema } from '@/lib/folders/schema'
import {
  moveFilesToFolder,
  sanitizeFolderSegment,
  updateFolder,
  validateOwnedFolderId,
} from '@/lib/folders/service'

const mocks = vi.hoisted(() => ({
  vaultFolder: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    update: vi.fn(),
  },
  file: { updateMany: vi.fn() },
  $queryRaw: vi.fn(),
  transaction: vi.fn(),
}))
vi.mock('@/lib/database/prisma', () => ({
  prisma: { ...mocks, $transaction: mocks.transaction },
}))

const folder = {
  id: 'folder',
  name: 'Photos',
  parentId: null,
  shareToken: null,
  _count: { files: 2 },
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.transaction.mockImplementation((callback) => callback(mocks))
  mocks.vaultFolder.update.mockImplementation(({ data }) => ({
    ...folder,
    ...data,
  }))
})

describe('owner-isolated folder mutations', () => {
  it('validates upload destinations using the supplied transaction', async () => {
    const tx = {
      vaultFolder: { findFirst: vi.fn().mockResolvedValue({ id: 'own' }) },
    }
    await expect(
      validateOwnedFolderId('owner', 'own', tx as never)
    ).resolves.toBe('own')
    await expect(
      validateOwnedFolderId('owner', null, tx as never)
    ).resolves.toBeNull()
    expect(tx.vaultFolder.findFirst).toHaveBeenCalledTimes(1)
    expect(mocks.vaultFolder.findFirst).not.toHaveBeenCalled()
  })

  it('rejects foreign folders before moving files, without revealing their existence', async () => {
    mocks.vaultFolder.findFirst.mockResolvedValue(null)
    await expect(
      moveFilesToFolder('owner', { fileIds: ['file'], folderId: 'foreign' })
    ).rejects.toMatchObject({ status: 404, message: 'Folder not found.' })
    expect(mocks.file.updateMany).not.toHaveBeenCalled()
  })
})

describe('moving a folder', () => {
  // Work > Reports > 2026, and Archive beside Work.
  const tree = [
    { id: 'work', parentId: null },
    { id: 'reports', parentId: 'work' },
    { id: '2026', parentId: 'reports' },
    { id: 'archive', parentId: null },
  ]
  beforeEach(() => {
    mocks.vaultFolder.findMany.mockResolvedValue(tree)
    mocks.vaultFolder.findFirst.mockImplementation(async ({ where }) => {
      const found = tree.find(({ id }) => id === where.id)
      return found ? { ...found, shareToken: null } : null
    })
  })
  const written = () => mocks.vaultFolder.update.mock.calls[0][0]

  it('leaves a folder that is already there where it is', async () => {
    await updateFolder('owner', 'reports', { parentId: 'work', name: 'Same' })
    expect(written().data).toEqual({ name: 'Same', normalizedName: 'same' })
    expect(mocks.vaultFolder.findMany).not.toHaveBeenCalled()
  })

  it('stops walking a tree that loops, should stored data ever hold one', async () => {
    mocks.vaultFolder.findMany.mockResolvedValue([
      ...tree,
      { id: 'a', parentId: 'b' },
      { id: 'b', parentId: 'a' },
    ])
    mocks.vaultFolder.findFirst.mockImplementation(async ({ where }) => ({
      id: where.id,
      parentId: null,
      shareToken: null,
    }))
    await updateFolder('owner', 'archive', { parentId: 'a' })
    expect(written().data).toEqual({ parentId: 'a' })
  })
})

describe('sanitizing dropped folder segments', () => {
  it('normalizes NFKC and strips Unicode control and format characters so output always satisfies folderNameSchema', () => {
    // macOS NFD decomposes Café as Cafe\u0301; NFKC unifies it with UI-created Café.
    expect(sanitizeFolderSegment('Cafe\u0301')).toBe('Caf\u00e9')
    expect(sanitizeFolderSegment('  Vacation 2026  ')).toBe('Vacation 2026')
    expect(sanitizeFolderSegment('a/b\\c\x00d')).toBe('a b cd')
    // Zero-width spaces and bidi format chars are stripped instead of bypassing isPlainName.
    expect(sanitizeFolderSegment('\u200b\u202e')).toBe('Folder')
    expect(sanitizeFolderSegment('Notes\u200b2026')).toBe('Notes2026')
    // Fullwidth slashes and reserved dots normalize before checking slashes and ./..
    expect(sanitizeFolderSegment('a\uff0fb')).toBe('a b')
    expect(sanitizeFolderSegment('\uff0e\uff0e')).toBe('Folder')
    expect(sanitizeFolderSegment('.\u200b.')).toBe('Folder')

    for (const raw of [
      'Cafe\u0301',
      '\u200b',
      'a\uff0fb',
      '\uff0e\uff0e',
      '..',
      '.',
      '',
      'a/b\\c\x00d',
      'x'.repeat(120),
      `${'a'.repeat(79)}\u{20bb7}`,
      `${'a'.repeat(78)}\u{20bb7}`,
      '\u{20bb7}'.repeat(50),
    ]) {
      expect(
        folderNameSchema.safeParse(sanitizeFolderSegment(raw)).success,
        raw
      ).toBe(true)
    }
    expect(sanitizeFolderSegment(`${'a'.repeat(79)}\u{20bb7}`)).toBe(
      'a'.repeat(79)
    )
    expect(sanitizeFolderSegment(`${'a'.repeat(78)}\u{20bb7}`)).toBe(
      `${'a'.repeat(78)}\u{20bb7}`
    )
  })
})
