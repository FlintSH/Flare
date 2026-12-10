import { describe, expect, it } from 'vitest'

import { choosableFolders } from '@/hooks/use-folders'

const folder = (id: string, parentId: string | null = null) => ({
  id,
  name: id,
  parentId,
  fileCount: 0,
  shareToken: null,
})

const folders = [
  folder('work'),
  folder('receipts', 'work'),
  folder('2026', 'receipts'),
  folder('travel'),
]

const ids = (list: { id: string }[]) => list.map(({ id }) => id)

describe('choosableFolders', () => {
  it('offers every folder when none is excluded', () => {
    expect(choosableFolders(folders)).toBe(folders)
    expect(choosableFolders(folders, [])).toBe(folders)
  })

  it('leaves out an excluded folder and everything inside it', () => {
    expect(ids(choosableFolders(folders, ['work']))).toEqual(['travel'])
    expect(ids(choosableFolders(folders, ['receipts']))).toEqual([
      'work',
      'travel',
    ])
  })

  it('keeps the folders around an excluded one', () => {
    expect(ids(choosableFolders(folders, ['2026', 'travel']))).toEqual([
      'work',
      'receipts',
    ])
  })

  it('ignores an excluded folder that is not listed', () => {
    expect(ids(choosableFolders(folders, ['gone']))).toEqual(ids(folders))
  })
})
