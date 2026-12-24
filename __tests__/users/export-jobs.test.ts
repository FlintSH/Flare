import type { DataExport } from '@prisma/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  EXPORT_ATTEMPTS,
  FAILED_MESSAGE,
  runExport,
  signedLifetimeSeconds,
} from '@/lib/users/export-jobs'

const mocks = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(),
    dataExport: { update: vi.fn() },
    storageDeletion: { create: vi.fn() },
  }
  return {
    tx,
    prisma: {
      $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) =>
        fn(tx)
      ),
      dataExport: {
        updateMany: vi.fn(),
        findFirst: vi.fn(),
      },
    },
    getConfig: vi.fn(),
    queueStorageDeletion: vi.fn(),
  }
})

vi.mock('@/lib/database/prisma', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/config', () => ({ getConfig: mocks.getConfig }))
vi.mock('@/lib/storage/deletion', () => ({
  queueStorageDeletion: mocks.queueStorageDeletion,
}))

beforeEach(() => {
  vi.resetAllMocks()
  mocks.prisma.$transaction.mockImplementation(async (fn) => fn(mocks.tx))
  mocks.getConfig.mockResolvedValue({
    settings: { general: { storage: { exportLifetimeHours: 72 } } },
  })
})

describe('data export job safety invariants', () => {
  it('clamps signedLifetimeSeconds to [1, 21600] including past and invalid dates', () => {
    const now = 1_700_000_000_000
    expect(signedLifetimeSeconds(new Date(now + 90_500), now)).toBe(90)
    expect(signedLifetimeSeconds(new Date(now + 500_000_000), now)).toBe(21_600)
    expect(signedLifetimeSeconds(new Date(now - 5_000), now)).toBe(1)
    expect(signedLifetimeSeconds(new Date('invalid'), now)).toBe(1)
    expect(signedLifetimeSeconds(new Date(now + 60_000), Number.NaN)).toBe(1)
  })

  it('fails an exhausted recovery claim with null path without queuing phantom ZIP deletions', async () => {
    const claimed: DataExport = {
      id: 'exp-1',
      userId: 'user-1',
      status: 'running',
      stage: null,
      attempts: EXPORT_ATTEMPTS,
      files: 0,
      filesDone: 0,
      bytes: BigInt(0),
      bytesDone: BigInt(0),
      current: null,
      skipped: 0,
      path: null,
      storageTarget: null,
      size: null,
      error: null,
      leaseId: 'lease-final',
      leaseUntil: new Date(Date.now() + 120_000),
      snapshotAt: new Date(),
      startedAt: new Date(),
      finishedAt: null,
      expiresAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    }
    mocks.tx.$queryRaw.mockResolvedValue([claimed])
    mocks.tx.dataExport.update.mockResolvedValue({
      ...claimed,
      status: 'failed',
    })

    await runExport(claimed, {} as never)

    expect(mocks.queueStorageDeletion).not.toHaveBeenCalled()
    expect(mocks.tx.dataExport.update).toHaveBeenCalledWith({
      where: { id: 'exp-1' },
      data: expect.objectContaining({
        status: 'failed',
        error: FAILED_MESSAGE,
        path: null,
        leaseId: null,
        leaseUntil: null,
      }),
    })
  })
})
