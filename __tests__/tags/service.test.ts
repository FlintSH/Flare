import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  applyAutomaticTags,
  applyTagToExistingFiles,
  changeFileTags,
} from '@/lib/tags/service'

const mocks = vi.hoisted(() => ({
  file: { findUnique: vi.fn(), findMany: vi.fn(), count: vi.fn() },
  vaultTag: { findMany: vi.fn(), findFirst: vi.fn() },
  vaultFileTag: { createMany: vi.fn(), updateMany: vi.fn() },
  transaction: vi.fn(),
}))
vi.mock('@/lib/database/prisma', () => ({
  prisma: { ...mocks, $transaction: mocks.transaction },
}))

beforeEach(() => {
  vi.resetAllMocks()
  mocks.transaction.mockImplementation((callback) => callback(mocks))
  mocks.vaultTag.findFirst.mockResolvedValue({
    id: 'tag-work',
    ruleSource: 'filename',
    ruleText: 'invoice',
  })
  mocks.vaultFileTag.createMany.mockResolvedValue({ count: 1 })
  mocks.file.findUnique.mockResolvedValue({
    id: 'file-one',
    userId: 'owner',
    name: 'Invoice.png',
    ocrText: 'Receipt from Acme',
  })
})

describe('tag ownership and automatic assignment', () => {
  it('does not reveal whether another account owns a requested tag', async () => {
    mocks.vaultTag.findFirst.mockResolvedValue(null)
    await expect(
      changeFileTags('admin', {
        fileIds: ['owned'],
        tagId: 'foreign-tag',
        action: 'remove',
      })
    ).rejects.toMatchObject({ status: 404, message: 'Tag not found.' })
    expect(mocks.file.count).not.toHaveBeenCalled()
    expect(mocks.vaultFileTag.createMany).not.toHaveBeenCalled()
  })

  it('matches only the owner and requested source, without reviving exclusions', async () => {
    mocks.vaultTag.findMany.mockResolvedValue([
      { id: 'matching', ruleText: 'iNvOiCe' },
      { id: 'other', ruleText: 'acme' },
    ])
    await expect(applyAutomaticTags('file-one', 'filename')).resolves.toBe(1)
    expect(mocks.vaultTag.findMany).toHaveBeenCalledWith({
      where: { userId: 'owner', ruleSource: 'filename' },
      select: { id: true, ruleText: true },
    })
    expect(mocks.vaultFileTag.createMany).toHaveBeenCalledWith({
      data: [{ fileId: 'file-one', tagId: 'matching' }],
      skipDuplicates: true,
    })
    expect(mocks.vaultFileTag.updateMany).not.toHaveBeenCalled()
  })

  it('uses saved OCR text, and tolerates files deleted before OCR completion', async () => {
    mocks.vaultTag.findMany.mockResolvedValue([
      { id: 'ocr-tag', ruleText: 'acme' },
    ])
    await applyAutomaticTags('file-one', 'ocr')
    expect(mocks.vaultFileTag.createMany).toHaveBeenCalledWith({
      data: [{ fileId: 'file-one', tagId: 'ocr-tag' }],
      skipDuplicates: true,
    })
    mocks.file.findUnique.mockResolvedValue(null)
    await expect(applyAutomaticTags('deleted', 'ocr')).resolves.toBe(0)
    expect(mocks.vaultTag.findMany).toHaveBeenCalledTimes(1)
  })

  it('requires an owned tag with a rule before scanning existing files', async () => {
    mocks.vaultTag.findFirst.mockResolvedValue({
      id: 'tag',
      ruleSource: null,
      ruleText: null,
    })
    await expect(applyTagToExistingFiles('owner', 'tag')).rejects.toMatchObject(
      { status: 400 }
    )
    expect(mocks.file.findMany).not.toHaveBeenCalled()
  })
})
