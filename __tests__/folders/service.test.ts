import { beforeEach, describe, expect, it, vi } from 'vitest'

import { folderNameSchema } from '@/lib/folders/schema'
import {
  createFolder,
  deleteFolder,
  insertFolder,
  listFolders,
  moveFilesToFolder,
  sanitizeFolderSegment,
  updateFolder,
  validateOwnedFolderId,
} from '@/lib/folders/service'

const mocks = vi.hoisted(() => ({
  vaultFolder: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
  file: { count: vi.fn(), groupBy: vi.fn(), updateMany: vi.fn() },
  uploadProfile: { findMany: vi.fn(), update: vi.fn() },
  apiToken: { findMany: vi.fn(), update: vi.fn() },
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
  mocks.vaultFolder.findFirst.mockResolvedValue(folder)
  mocks.vaultFolder.create.mockImplementation(({ data }) => ({
    ...folder,
    ...data,
  }))
  mocks.vaultFolder.update.mockImplementation(({ data }) => ({
    ...folder,
    ...data,
  }))
  mocks.file.count.mockResolvedValue(1)
  mocks.file.updateMany.mockResolvedValue({ count: 1 })
})

describe('an account’s folder list', () => {
  const stored = (
    id: string,
    name: string,
    parentId: string | null = null
  ) => ({
    id,
    name,
    parentId,
    shareToken: null,
  })

  it('counts each folder’s files, and nothing for a folder without any', async () => {
    mocks.vaultFolder.findMany.mockResolvedValue([
      stored('archive', 'Archive'),
      stored('empty', 'Empty'),
      stored('photos', 'Photos', 'archive'),
    ])
    // Only folders that hold files have a group.
    mocks.file.groupBy.mockResolvedValue([
      { folderId: 'photos', _count: { _all: 4 } },
      { folderId: 'archive', _count: { _all: 1 } },
    ])
    expect(await listFolders('owner')).toEqual([
      { ...stored('archive', 'Archive'), fileCount: 1 },
      { ...stored('empty', 'Empty'), fileCount: 0 },
      { ...stored('photos', 'Photos', 'archive'), fileCount: 4 },
    ])
  })

  it('reads the folders and the counts for the owner alone, in name order', async () => {
    mocks.vaultFolder.findMany.mockResolvedValue([])
    mocks.file.groupBy.mockResolvedValue([])
    expect(await listFolders('owner')).toEqual([])
    expect(mocks.vaultFolder.findMany).toHaveBeenCalledWith({
      where: { userId: 'owner' },
      orderBy: [{ normalizedName: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, parentId: true, shareToken: true },
    })
    expect(mocks.file.groupBy).toHaveBeenCalledWith({
      by: ['folderId'],
      where: { userId: 'owner', folderId: { not: null } },
      _count: { _all: true },
    })
  })

  it('leaves out a count whose folder is not in the list', async () => {
    mocks.vaultFolder.findMany.mockResolvedValue([stored('photos', 'Photos')])
    mocks.file.groupBy.mockResolvedValue([
      { folderId: 'deleted-meanwhile', _count: { _all: 9 } },
    ])
    expect(await listFolders('owner')).toEqual([
      { ...stored('photos', 'Photos'), fileCount: 0 },
    ])
  })
})

describe('owner-isolated folder mutations', () => {
  it('validates the parent inside the owner lock before creating a private folder', async () => {
    expect(
      await createFolder('owner', { name: 'Week 1', parentId: 'folder' })
    ).toEqual({
      id: 'folder',
      name: 'Week 1',
      parentId: 'folder',
      shareToken: null,
      fileCount: 2,
    })
    expect(mocks.vaultFolder.findFirst).toHaveBeenCalledWith({
      where: { id: 'folder', userId: 'owner' },
      select: { id: true },
    })
    expect(mocks.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.vaultFolder.findFirst.mock.invocationCallOrder[0]
    )
    mocks.vaultFolder.findFirst.mockResolvedValue(null)
    await expect(
      createFolder('admin', { name: 'Week 2', parentId: 'foreign' })
    ).rejects.toMatchObject({ status: 404 })
    expect(mocks.vaultFolder.create).toHaveBeenCalledTimes(1)
  })

  it('creates folders with the case-insensitive key and only the fields a caller selects', async () => {
    const tx = {
      vaultFolder: { create: vi.fn().mockResolvedValue({ id: 'created' }) },
    }
    await expect(
      insertFolder(
        tx as never,
        'owner',
        { name: 'Week 1', parentId: 'folder' },
        { id: true }
      )
    ).resolves.toEqual({ id: 'created' })
    expect(tx.vaultFolder.create).toHaveBeenCalledWith({
      data: {
        userId: 'owner',
        name: 'Week 1',
        normalizedName: 'week 1',
        parentId: 'folder',
      },
      select: { id: true },
    })
    expect(mocks.vaultFolder.create).not.toHaveBeenCalled()
  })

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

  it('rejects foreign folders before checking files, without revealing their existence', async () => {
    mocks.vaultFolder.findFirst.mockResolvedValue(null)
    await expect(
      moveFilesToFolder('owner', { fileIds: ['file'], folderId: 'foreign' })
    ).rejects.toMatchObject({ status: 404, message: 'Folder not found.' })
    expect(mocks.file.count).not.toHaveBeenCalled()
    expect(mocks.file.updateMany).not.toHaveBeenCalled()
  })

  it('deduplicates moves and changes only folder membership, including moving back to unfiled', async () => {
    for (const folderId of ['folder', null]) {
      expect(
        await moveFilesToFolder('owner', {
          fileIds: ['file', 'file'],
          folderId,
        })
      ).toBe(1)
      expect(mocks.file.updateMany).toHaveBeenLastCalledWith({
        where: { userId: 'owner', id: { in: ['file'] } },
        data: { folderId },
      })
    }
  })

  it('rolls back a move if a selected file disappears after the ownership check', async () => {
    mocks.file.updateMany.mockResolvedValue({ count: 0 })
    await expect(
      moveFilesToFolder('owner', { fileIds: ['file'], folderId: null })
    ).rejects.toMatchObject({ status: 404 })
  })

  it('gives foreign-folder rename, sharing, and deletion the same not-found result', async () => {
    mocks.vaultFolder.findFirst.mockResolvedValue(null)
    await expect(
      updateFolder('admin', 'foreign', { name: 'Renamed', sharing: true })
    ).rejects.toMatchObject({ status: 404, message: 'Folder not found.' })
    await expect(deleteFolder('admin', 'foreign')).rejects.toMatchObject({
      status: 404,
      message: 'Folder not found.',
    })
    expect(mocks.vaultFolder.update).not.toHaveBeenCalled()
    expect(mocks.vaultFolder.delete).not.toHaveBeenCalled()
  })

  it('preserves a live share link and rotates it after revocation', async () => {
    const first = await updateFolder('owner', 'folder', { sharing: true })
    expect(first.shareToken).toMatch(/^[A-Za-z0-9_-]{43}$/)
    mocks.vaultFolder.findFirst.mockResolvedValue({
      ...folder,
      shareToken: first.shareToken,
    })
    expect(
      (await updateFolder('owner', 'folder', { sharing: true })).shareToken
    ).toBe(first.shareToken)
    expect(
      (await updateFolder('owner', 'folder', { sharing: false })).shareToken
    ).toBeNull()
    mocks.vaultFolder.findFirst.mockResolvedValue(folder)
    expect(
      (await updateFolder('owner', 'folder', { sharing: true })).shareToken
    ).not.toBe(first.shareToken)
  })

  it('renames without changing sharing, files, or hierarchy', async () => {
    await updateFolder('owner', 'folder', { name: 'Marketing' })
    expect(mocks.vaultFolder.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'folder', userId: 'owner' },
        data: { name: 'Marketing', normalizedName: 'marketing' },
      })
    )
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

  it('puts it under another folder of the account, with the account locked', async () => {
    await updateFolder('owner', 'reports', { parentId: 'archive' })
    // The new parent is looked up among the owner's folders.
    expect(mocks.vaultFolder.findFirst).toHaveBeenCalledWith({
      where: { id: 'archive', userId: 'owner' },
      select: { id: true },
    })
    expect(written()).toMatchObject({
      where: { id: 'reports', userId: 'owner' },
      data: { parentId: 'archive' },
    })
    expect(mocks.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.vaultFolder.findFirst.mock.invocationCallOrder[0]
    )
    // Its files and subfolders are not touched: they move with it.
    expect(mocks.file.updateMany).not.toHaveBeenCalled()
  })

  it('moves it to the top level with a null parent', async () => {
    await updateFolder('owner', 'reports', { parentId: null })
    expect(written().data).toEqual({ parentId: null })
    expect(mocks.vaultFolder.findMany).not.toHaveBeenCalled()
  })

  it('renames and moves in one change', async () => {
    await updateFolder('owner', '2026', { name: 'Old', parentId: 'archive' })
    expect(written().data).toEqual({
      name: 'Old',
      normalizedName: 'old',
      parentId: 'archive',
    })
  })

  it.each([
    ['itself', 'work', 'work'],
    ['its subfolder', 'work', 'reports'],
    ['a folder further down', 'work', '2026'],
    ['its own subfolder, from the middle of the tree', 'reports', '2026'],
  ])('refuses to move it into %s', async (_where, id, parentId) => {
    await expect(updateFolder('owner', id, { parentId })).rejects.toMatchObject(
      {
        status: 400,
        message:
          'A folder cannot be moved into itself or one of its subfolders.',
      }
    )
    expect(mocks.vaultFolder.update).not.toHaveBeenCalled()
  })

  it('refuses a parent that is not one of the account’s folders', async () => {
    await expect(
      updateFolder('owner', 'reports', { parentId: 'someone-elses' })
    ).rejects.toMatchObject({ status: 404, message: 'Folder not found.' })
    expect(mocks.vaultFolder.update).not.toHaveBeenCalled()
  })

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

describe('deleting a folder that saved settings name', () => {
  it('takes it out of the profiles and tokens that file uploads in it', async () => {
    mocks.vaultFolder.findMany.mockResolvedValue([])
    mocks.uploadProfile.findMany.mockResolvedValue([
      { id: 'filed', options: { folderId: 'folder', visibility: 'PRIVATE' } },
      { id: 'elsewhere', options: { folderId: 'other' } },
      { id: 'plain', options: {} },
    ])
    mocks.apiToken.findMany.mockResolvedValue([
      { id: 'tool', uploadOptions: { folderId: 'folder', tagIds: ['shots'] } },
      { id: 'only-folder', uploadOptions: { folderId: 'folder' } },
      { id: 'elsewhere', uploadOptions: { folderId: 'other' } },
      { id: 'none', uploadOptions: null },
    ])
    await deleteFolder('owner', 'folder')
    expect(mocks.uploadProfile.findMany).toHaveBeenCalledWith({
      where: { userId: 'owner' },
      select: { id: true, options: true },
    })
    expect(mocks.uploadProfile.update.mock.calls).toEqual([
      [
        {
          where: { id: 'filed' },
          data: { options: { visibility: 'PRIVATE' } },
        },
      ],
    ])
    expect(mocks.apiToken.findMany).toHaveBeenCalledWith({
      where: { userId: 'owner' },
      select: { id: true, uploadOptions: true },
    })
    expect(mocks.apiToken.update.mock.calls).toEqual([
      [
        {
          where: { id: 'tool' },
          data: { uploadOptions: { tagIds: ['shots'] } },
        },
      ],
      // Left with settings that choose nothing, which still fix its uploads.
      [{ where: { id: 'only-folder' }, data: { uploadOptions: {} } }],
    ])
    // After the folder is gone, in the same transaction, under the row lock.
    expect(mocks.vaultFolder.delete.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.uploadProfile.findMany.mock.invocationCallOrder[0]
    )
    expect(mocks.transaction).toHaveBeenCalledTimes(1)
    expect(mocks.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.vaultFolder.delete.mock.invocationCallOrder[0]
    )
  })

  it('changes no saved settings for a folder that is not the account’s', async () => {
    mocks.vaultFolder.findFirst.mockResolvedValue(null)
    await expect(deleteFolder('owner', 'foreign')).rejects.toMatchObject({
      status: 404,
    })
    expect(mocks.uploadProfile.findMany).not.toHaveBeenCalled()
    expect(mocks.apiToken.findMany).not.toHaveBeenCalled()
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
    ]) {
      expect(
        folderNameSchema.safeParse(sanitizeFolderSegment(raw)).success,
        raw
      ).toBe(true)
    }
  })
})
