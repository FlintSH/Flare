import { describe, expect, it } from 'vitest'

import {
  batchStatus,
  batchSummary,
  deriveBatchViewState,
  queueIsPaused,
} from '@/components/upload/batch-summary'
import {
  canCopyCollapsed,
  canDismissWithoutConfirm,
  cancelConfirmTarget,
  dockHeading,
  dockProgressDetail,
  dockRows,
  dockSummary,
  isConfirmStillActive,
  isDockVisible,
} from '@/components/upload/dock-state'
import { progressLine, progressOf } from '@/components/upload/tray-display'

import { setUploadDockMounted, uploadDockState } from '@/lib/uploads/activity'
import type { PauseState, TrayFile } from '@/lib/uploads/tray'

const NO_PAUSE: PauseState = { kind: 'none' }

function trayFile(overrides: Partial<TrayFile> & { key: number }): TrayFile {
  return {
    batch: 1,
    name: `file-${overrides.key}.txt`,
    size: 1_000,
    type: 'text/plain',
    status: 'waiting',
    uploaded: 0,
    progress: 0,
    speed: null,
    ...overrides,
  }
}

describe('corner upload dock state', () => {
  it('only offers one-tap copy for a complete batch with all links available', () => {
    const saved = trayFile({
      key: 1,
      status: 'done',
      result: { id: '1', link: 'https://f/1', name: 'file.txt' },
    })
    const success = batchSummary([saved], 1, null)
    expect(
      canCopyCollapsed(success, dockHeading(success, NO_PAUSE, null))
    ).toBe(true)
    expect(
      canCopyCollapsed(
        success,
        dockHeading(success, NO_PAUSE, { found: 1, cancel: () => {} })
      )
    ).toBe(false)
    for (const status of [
      'failed',
      'sending',
      'waiting',
      'paused',
      'held',
      'done',
    ] as const) {
      const partial = batchSummary(
        [saved, trayFile({ key: 2, status })],
        1,
        null
      )
      expect(
        canCopyCollapsed(partial, dockHeading(partial, NO_PAUSE, null))
      ).toBe(false)
    }
  })

  it('shows filters only when they narrow the batch and never hides rows behind absent controls', () => {
    const queued = Array.from({ length: 13 }, (_, key) => trayFile({ key }))
    const active = batchSummary(queued, 1, null)
    expect(
      deriveBatchViewState(active, NO_PAUSE, 'all', 'auto').showFilterStrip
    ).toBe(false)
    const failures = queued.map((item) => ({
      ...item,
      status: 'failed' as const,
    }))
    const allFailed = batchSummary(failures, 1, null)
    expect(
      deriveBatchViewState(allFailed, NO_PAUSE, 'failed', 'auto')
        .showFilterStrip
    ).toBe(false)
    const mixed = batchSummary([queued[0]!, failures[1]!], 1, null)
    expect(
      deriveBatchViewState(mixed, NO_PAUSE, 'failed', 'auto')
    ).toMatchObject({ showFilterStrip: true, activeFilter: 'failed' })
    const retried = batchSummary(
      [
        queued[0]!,
        trayFile({
          key: 2,
          status: 'done',
          result: { id: '2', link: 'https://f/2', name: 'done.txt' },
        }),
      ],
      1,
      null
    )
    expect(
      deriveBatchViewState(retried, NO_PAUSE, 'done', 'auto')
    ).toMatchObject({ showFilterStrip: false, activeFilter: 'all' })
  })

  it('only offers batch controls for transfers that can still be stopped', () => {
    const saved = trayFile({ key: 1, status: 'sending', uploaded: 1000 })
    const finishing = batchSummary([saved], 1, null)
    expect(finishing.going).toBe(true)
    expect(finishing.canPause).toBe(false)
    expect(canDismissWithoutConfirm(finishing, null)).toBe(true)
    const mixed = batchSummary([saved, trayFile({ key: 2 })], 1, null)
    expect(mixed.canPause).toBe(true)
    expect(canDismissWithoutConfirm(mixed, null)).toBe(false)
  })

  it('distinguishes backoff and a single failure from a paused queue', () => {
    const active = batchSummary(
      [trayFile({ key: 1, status: 'sending', uploaded: 1000, retrying: true })],
      1,
      null
    )
    expect(progressOf(active.sending!).finishing).toBe(false)
    expect(progressLine(active.sending!)).toBe('Retrying…')
    expect(batchStatus(active, NO_PAUSE, null)).toEqual(['Retrying…', null])
    expect(dockHeading(active, NO_PAUSE, null).title).toBe('Retrying…')
    const failed = batchSummary(
      [trayFile({ key: 1, status: 'failed' })],
      1,
      null
    )
    const pause = { kind: 'error', key: 1, reason: 'Unavailable' } as const
    expect(queueIsPaused(failed, pause)).toBe(false)
    const manual = { kind: 'user' } as const
    expect(queueIsPaused(failed, manual)).toBe(true)
    expect(batchStatus(failed, manual, null)[0]).toBe('Paused')
    expect(dockHeading(failed, manual, null).title).toBe('Uploads paused')
    expect(queueIsPaused(failed, { ...pause, key: 2 })).toBe(true)
    expect(queueIsPaused(failed, { kind: 'offline' })).toBe(true)
    expect(batchStatus(failed, pause, null)).toEqual(['Upload failed', null])
    const queued = batchSummary(
      [...failed.newest, trayFile({ key: 2, status: 'waiting' })],
      1,
      null
    )
    expect(queueIsPaused(queued, pause)).toBe(true)
    expect(dockHeading(failed, pause, null).title).toBe('Upload failed')
  })

  it('formats concise headings across scan, active, paused, offline, held, failed, and done states', () => {
    const empty = batchSummary([], 1, null)
    expect(
      dockHeading(empty, NO_PAUSE, { found: 1240, cancel: () => {} })
    ).toEqual({
      icon: 'scan',
      title: 'Scanning folder…',
      detail: '1,240 found',
    })

    const singleUploading = batchSummary(
      [trayFile({ key: 1, status: 'sending', uploaded: 400, progress: 40 })],
      1,
      null
    )
    expect(dockHeading(singleUploading, NO_PAUSE, null)).toEqual({
      icon: 'uploading',
      title: 'Uploading',
      detail: null,
    })

    const multiUploading = batchSummary(
      [
        trayFile({
          key: 1,
          status: 'done',
          uploaded: 1_000,
          progress: 100,
          result: { id: '1', link: 'https://f/1', name: 'a.txt' },
        }),
        trayFile({ key: 2, status: 'sending', uploaded: 200, progress: 20 }),
        trayFile({ key: 3, status: 'waiting' }),
      ],
      1,
      null
    )
    expect(dockHeading(multiUploading, NO_PAUSE, null)).toEqual({
      icon: 'uploading',
      title: 'Uploading 2/3',
      detail: null,
    })

    expect(dockHeading(multiUploading, { kind: 'offline' }, null)).toEqual({
      icon: 'offline',
      title: 'Offline · waiting',
      detail: '1 left',
    })

    expect(dockHeading(multiUploading, { kind: 'user' }, null)).toEqual({
      icon: 'paused',
      title: 'Uploads paused',
      detail: '1 of 3',
    })

    const errorPaused = batchSummary(
      [
        trayFile({
          key: 1,
          status: 'failed',
          reason: 'Storage quota reached.',
        }),
        trayFile({ key: 2, status: 'waiting' }),
      ],
      1,
      null
    )
    expect(
      dockHeading(
        errorPaused,
        { kind: 'error', key: 1, reason: 'Storage quota reached.' },
        null
      )
    ).toEqual({
      icon: 'failed',
      title: 'Uploads paused',
      detail: '1 waiting',
    })

    const held = batchSummary(
      [trayFile({ key: 1, status: 'held', reason: 'Check password' })],
      1,
      null
    )
    expect(dockHeading(held, NO_PAUSE, null)).toEqual({
      icon: 'paused',
      title: '1 item waiting',
      detail: null,
    })

    const allFailed = batchSummary(
      [
        trayFile({ key: 1, status: 'failed', reason: 'Type mismatch' }),
        trayFile({ key: 2, status: 'failed', reason: 'Too large' }),
      ],
      1,
      null
    )
    expect(dockHeading(allFailed, NO_PAUSE, null)).toEqual({
      icon: 'failed',
      title: '2 uploads failed',
      detail: null,
    })

    const mixedFailed = batchSummary(
      [
        trayFile({
          key: 1,
          status: 'done',
          uploaded: 1_000,
          progress: 100,
          result: { id: '1', link: 'https://f/1', name: 'a.txt' },
        }),
        trayFile({ key: 2, status: 'failed', reason: 'Blocked' }),
      ],
      1,
      null
    )
    expect(dockHeading(mixedFailed, NO_PAUSE, null)).toEqual({
      icon: 'failed',
      title: '1 uploaded · 1 failed',
      detail: null,
    })

    const complete = batchSummary(
      [
        trayFile({
          key: 1,
          size: 2048,
          status: 'done',
          uploaded: 2048,
          progress: 100,
          result: { id: '1', link: 'https://f/1', name: 'a.txt' },
        }),
        trayFile({
          key: 2,
          size: 2048,
          status: 'done',
          uploaded: 2048,
          progress: 100,
          result: { id: '2', link: 'https://f/2', name: 'b.txt' },
        }),
      ],
      1,
      null
    )
    expect(dockHeading(complete, NO_PAUSE, null)).toEqual({
      icon: 'done',
      title: '2 uploads complete',
      detail: '4 KB',
    })
  })

  it('computes transfer progress percentage, speed, and ETA only while going', () => {
    const active = batchSummary(
      [
        trayFile({
          key: 1,
          size: 10_000_000,
          status: 'sending',
          uploaded: 5_000_000,
          progress: 50,
        }),
      ],
      1,
      null
    )
    const activeDetail = dockProgressDetail(active, 1_000_000)
    expect(activeDetail.percent).toBe(50)
    expect(activeDetail.metrics).toContain('/s')
    expect(activeDetail.metrics).toContain('about 5 s left')

    const paused = batchSummary(
      [
        trayFile({
          key: 1,
          size: 10_000_000,
          status: 'paused',
          uploaded: 5_000_000,
          progress: 50,
        }),
      ],
      1,
      null
    )
    const pausedDetail = dockProgressDetail(paused, 1_000_000)
    expect(pausedDetail.percent).toBe(50)
    expect(pausedDetail.metrics).not.toContain('/s')
    expect(pausedDetail.metrics).not.toContain('left')
  })

  it('pins active, paused, and failed rows to the top and falls back from failed filter when cleared', () => {
    const summary = batchSummary(
      [
        trayFile({
          key: 1,
          status: 'done',
          uploaded: 1_000,
          progress: 100,
          result: { id: '1', link: 'https://f/1', name: 'done.txt' },
        }),
        trayFile({ key: 2, status: 'failed', reason: 'Oops' }),
        trayFile({ key: 3, status: 'sending', uploaded: 100, progress: 10 }),
        trayFile({ key: 4, status: 'paused', uploaded: 50, progress: 5 }),
      ],
      1,
      null
    )

    expect(dockRows(summary, 'all').map((f) => f.key)).toEqual([3, 4, 2, 1])
    expect(dockRows(summary, 'failed').map((f) => f.key)).toEqual([2])

    const allDone = batchSummary(
      [
        trayFile({
          key: 1,
          status: 'done',
          uploaded: 1_000,
          progress: 100,
          result: { id: '1', link: 'https://f/1', name: 'done.txt' },
        }),
      ],
      1,
      null
    )
    expect(dockRows(allDone, 'failed').map((f) => f.key)).toEqual([1])
  })

  it('requires cancel confirmation while scanning or while any item is pending', () => {
    const done = batchSummary(
      [
        trayFile({
          key: 1,
          status: 'done',
          uploaded: 1_000,
          progress: 100,
          result: { id: '1', link: 'https://f/1', name: 'done.txt' },
        }),
      ],
      1,
      null
    )
    expect(canDismissWithoutConfirm(done, null)).toBe(true)
    expect(canDismissWithoutConfirm(done, { found: 3, cancel: () => {} })).toBe(
      false
    )

    const paused = batchSummary(
      [trayFile({ key: 1, status: 'paused' })],
      1,
      null
    )
    expect(canDismissWithoutConfirm(paused, null)).toBe(false)
  })

  it('controls dock visibility cleanly across Upload page, dismissals, scans, and new activity', () => {
    const scan = { found: 5, cancel: () => {} }
    expect(isDockVisible(true, 3, 1, 0, null)).toBe(false)
    expect(isDockVisible(true, 0, 0, 0, scan)).toBe(false)
    expect(isDockVisible(false, 0, 0, 0, null)).toBe(false)
    expect(isDockVisible(false, 0, 0, 0, scan)).toBe(true)
    expect(isDockVisible(false, 2, 1, 0, null)).toBe(true)
    // Dismissed after activity 1 stays dismissed even if files remain.
    expect(isDockVisible(false, 1, 1, 1, null)).toBe(false)
    // New drop or retry bumps activityId -> reopens.
    expect(isDockVisible(false, 1, 2, 1, null)).toBe(true)
  })

  it('tracks mount state for deduplicating upload toasts', () => {
    let calls = 0
    const unsub = uploadDockState.subscribe(() => {
      calls += 1
    })
    setUploadDockMounted(true)
    expect(uploadDockState.isMounted()).toBe(true)
    setUploadDockMounted(true)
    expect(calls).toBe(1)
    setUploadDockMounted(false)
    expect(uploadDockState.isMounted()).toBe(false)
    expect(calls).toBe(2)
    unsub()
  })

  it('includes earlier-batch pending transfers in dockSummary so retries stay visible', () => {
    const summary = dockSummary(
      [
        trayFile({
          key: 1,
          batch: 1,
          status: 'sending',
          uploaded: 400,
          progress: 40,
        }),
        trayFile({
          key: 2,
          batch: 2,
          status: 'done',
          uploaded: 1_000,
          progress: 100,
          result: { id: '2', link: 'https://f/2', name: 'newer.txt' },
        }),
      ],
      2,
      null
    )
    expect(summary.going).toBe(true)
    expect(summary.newest.map((f) => f.key)).toEqual([1, 2])
  })

  it('scopes cancel confirmation to the exact active batch or scan so old prompts never return', () => {
    const uploading = batchSummary(
      [trayFile({ key: 1, status: 'sending', uploaded: 100, progress: 10 })],
      1,
      null
    )
    const done = batchSummary(
      [
        trayFile({
          key: 1,
          status: 'done',
          uploaded: 1_000,
          progress: 100,
          result: { id: '1', link: 'https://f/1', name: 'a.txt' },
        }),
      ],
      1,
      null
    )

    const target1 = cancelConfirmTarget(uploading, 1, null)
    expect(target1).toEqual({
      kind: 'pending',
      activityId: 1,
      scanCancel: null,
    })
    expect(isConfirmStillActive(target1, target1)).toBe(true)
    // Batch 1 settles -> prompt closes.
    expect(
      isConfirmStillActive(target1, cancelConfirmTarget(done, 1, null))
    ).toBe(false)
    // Batch 2 starts -> old confirmation for activity 1 does NOT reappear.
    expect(
      isConfirmStillActive(target1, cancelConfirmTarget(uploading, 2, null))
    ).toBe(false)

    // Same scan progress ticks keep the prompt open; a subsequent scan clears it.
    const cancelScan1 = () => {}
    const cancelScan2 = () => {}
    const scanTarget1 = cancelConfirmTarget(done, 1, {
      found: 10,
      cancel: cancelScan1,
    })
    expect(
      isConfirmStillActive(
        scanTarget1,
        cancelConfirmTarget(done, 1, { found: 250, cancel: cancelScan1 })
      )
    ).toBe(true)
    expect(
      isConfirmStillActive(
        scanTarget1,
        cancelConfirmTarget(done, 1, { found: 5, cancel: cancelScan2 })
      )
    ).toBe(false)
  })
})
