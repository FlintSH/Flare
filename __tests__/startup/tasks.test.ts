import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { auditContext } from '@/lib/audit/context'

const mocks = vi.hoisted(() => ({
  process: vi.fn(),
  hashFilePasswords: vi.fn(),
  started: [] as string[],
  failing: undefined as string | undefined,
  startup: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock('@/lib/files/expiry', () => ({
  processDueExpirations: mocks.process,
  pruneFinishedExpirations: vi.fn(),
}))
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ warn: vi.fn() }),
  loggers: { startup: mocks.startup },
}))
vi.mock('@/lib/startup/file-passwords', () => ({
  hashFilePasswords: mocks.hashFilePasswords,
}))
vi.mock('@/lib/database/prisma', () => ({ prisma: {} }))
// The file expiry worker stays real, to show startup never waits for a poll.
for (const [path, name] of [
  ['@/lib/audit/retention', 'startAuditRetentionWorker'],
  ['@/lib/auth/security/worker', 'startSecurityCleanupWorker'],
  ['@/lib/email/worker', 'startMailWorker'],
  ['@/lib/integrations/worker', 'startWebhookWorker'],
  ['@/lib/mcp/worker', 'startTransferCleanupWorker'],
  ['@/lib/runtime/due-work', 'startDueWorkCheck'],
  ['@/lib/storage/deletion-worker', 'startStorageDeletionWorker'],
  ['@/lib/tags/worker', 'startOcrTagWorker'],
  ['@/lib/search/visual/indexer', 'startSearchIndexWorker'],
  ['@/lib/uploads/chunks', 'startUploadCleanupWorker'],
  ['@/lib/users/export-worker', 'startDataExportWorker'],
])
  vi.doMock(path, () => ({
    [name]: () => {
      if (mocks.failing === name) throw new Error(`${name} failed`)
      mocks.started.push(name)
    },
  }))

const workers = [
  'startAuditRetentionWorker',
  'startDataExportWorker',
  'startDueWorkCheck',
  'startMailWorker',
  'startOcrTagWorker',
  'startSearchIndexWorker',
  'startSecurityCleanupWorker',
  'startStorageDeletionWorker',
  'startTransferCleanupWorker',
  'startUploadCleanupWorker',
  'startWebhookWorker',
]
/** The workers startup started, sorted: the order they start in doesn't matter. */
const started = () => [...mocks.started].sort()

beforeEach(() => {
  vi.useFakeTimers()
  vi.resetAllMocks()
  mocks.started.length = 0
  mocks.failing = undefined
  mocks.hashFilePasswords.mockResolvedValue(undefined)
})
afterEach(async () => {
  // Starting a running worker returns it, so this stops the one startup started.
  const { startFileExpiryWorker } = await import('@/lib/files/expiry-worker')
  startFileExpiryWorker().stop()
})

describe('startup tasks', () => {
  it('starts every worker without waiting for a first poll', async () => {
    mocks.process.mockRejectedValue(new Error('Database unavailable'))
    const { runStartupTasks } = await import('@/lib/startup')
    await runStartupTasks()
    expect(started()).toEqual(workers)
    // The file expiry worker's interval, which hasn't run yet.
    expect(vi.getTimerCount()).toBe(1)
    expect(mocks.process).not.toHaveBeenCalled()
    expect(mocks.startup.error).not.toHaveBeenCalled()
    expect(mocks.startup.info).toHaveBeenCalledWith(
      'Startup tasks completed successfully',
      { duration: expect.any(Number) }
    )
  })

  it('hashes old file passwords in the background, outside the audit log', async () => {
    const scan = Promise.withResolvers<void>()
    let audited: boolean | undefined
    mocks.hashFilePasswords.mockImplementation(() => {
      audited = !auditContext.getStore()?.prismaAuditDisabled
      return scan.promise
    })
    const { runStartupTasks } = await import('@/lib/startup')
    await runStartupTasks()
    expect(audited).toBe(false)
    expect(mocks.startup.info).toHaveBeenCalledOnce()

    const lost = new Error('Database unavailable')
    scan.reject(lost)
    await vi.waitFor(() =>
      expect(mocks.startup.error).toHaveBeenCalledExactlyOnceWith(
        'File password check failed',
        lost
      )
    )
  })

  it('starts the remaining tasks when one fails to start', async () => {
    mocks.failing = 'startSecurityCleanupWorker'
    const { runStartupTasks } = await import('@/lib/startup')
    await expect(runStartupTasks()).resolves.toBeUndefined()
    expect(started()).toEqual(
      workers.filter((name) => name !== 'startSecurityCleanupWorker')
    )
    expect(vi.getTimerCount()).toBe(1)
    expect(mocks.startup.error).toHaveBeenCalledExactlyOnceWith(
      'Startup tasks failed',
      new Error('startSecurityCleanupWorker failed'),
      { task: 'security cleanup' }
    )
    expect(mocks.startup.info).not.toHaveBeenCalledWith(
      'Startup tasks completed successfully',
      expect.anything()
    )
  })
})
