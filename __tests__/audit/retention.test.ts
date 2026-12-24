import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { configureAuditWriter } from '@/lib/audit'
import {
  auditRetentionSetting,
  pruneAuditEvents,
  startAuditRetentionWorker,
} from '@/lib/audit/retention'

const executeRaw = vi.hoisted(() => vi.fn())
vi.mock('@/lib/database/prisma', () => ({
  prisma: { $executeRaw: executeRaw },
}))

describe('FLARE_AUDIT_RETENTION_DAYS', () => {
  it('keeps every event when unset, empty, or 0', () => {
    for (const value of [undefined, '', '  ', '0', '000'])
      expect(auditRetentionSetting(value)).toEqual({ days: null })
  })

  it('accepts whole days from 1 to 36500', () => {
    expect(auditRetentionSetting('1')).toEqual({ days: 1 })
    expect(auditRetentionSetting(' 365 ')).toEqual({ days: 365 })
    expect(auditRetentionSetting('36500')).toEqual({ days: 36_500 })
  })

  it('rejects anything else and keeps every event', () => {
    for (const value of [
      '-30',
      '1.5',
      '30d',
      '1e3',
      'thirty',
      '0x1e',
      '36501',
      '99999999999999999999',
    ]) {
      const setting = auditRetentionSetting(value)
      expect(setting.days).toBeNull()
      expect(setting.error).toContain('FLARE_AUDIT_RETENTION_DAYS')
    }
  })
})

describe('audit retention worker', () => {
  let worker: ReturnType<typeof startAuditRetentionWorker>
  beforeEach(() => {
    vi.useFakeTimers()
    executeRaw.mockReset().mockResolvedValue(0)
  })
  afterEach(() => {
    worker?.stop()
    worker = undefined
    vi.useRealTimers()
  })

  it('schedules nothing unless retention is set to a valid number of days', () => {
    for (const value of [undefined, '0', 'abc', '-1']) {
      expect(startAuditRetentionWorker(value)).toBeUndefined()
      expect(vi.getTimerCount()).toBe(0)
    }
  })

  it('prunes a minute after startup and then every hour', async () => {
    worker = startAuditRetentionWorker('30')
    await vi.advanceTimersByTimeAsync(59_000)
    expect(executeRaw).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(executeRaw).toHaveBeenCalledTimes(1)
    expect(executeRaw.mock.lastCall![1]).toEqual(
      new Date(Date.now() - 30 * 86_400_000)
    )
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(executeRaw).toHaveBeenCalledTimes(2)
  })
})

it('still records what earlier batches removed when a later batch fails', async () => {
  const recorded: Record<string, unknown>[] = []
  configureAuditWriter(async (event) => {
    recorded.push(event)
  })
  executeRaw
    .mockReset()
    .mockResolvedValueOnce(5_000)
    .mockResolvedValueOnce(5_000)
    .mockRejectedValueOnce(new Error('connection lost'))
  await expect(pruneAuditEvents(30)).rejects.toThrow('connection lost')
  expect(recorded).toHaveLength(1)
  expect(recorded[0]).toMatchObject({
    action: 'audit.retention.applied',
    details: { count: 10_000, complete: false, retentionDays: 30 },
  })
})
