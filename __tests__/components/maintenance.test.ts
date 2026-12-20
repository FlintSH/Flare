// @vitest-environment jsdom
import { createElement } from 'react'

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  type ReviewKind,
  StorageReview,
} from '@/components/settings/maintenance/review'

import type { StorageScanReport } from '@/lib/maintenance/types'

afterEach(cleanup)

const at = '2026-12-20T14:00:00Z'

function review(
  kind: ReviewKind,
  overrides: Partial<StorageScanReport> = {},
  blocked: string | null = null,
  storageDisabled = false
) {
  const run = vi.fn()
  const report = {
    scanId: 'scan-1',
    scannedAt: at,
    targetSummary: 'Local filesystem (uploads/)',
    orphansTotalCount: 2,
    orphans: ['one', 'two'].map((id, index) => ({
      id,
      category: 'upload',
      size: 1024 * (index + 1),
      modifiedAt: at,
      path: id,
      prefix: 'uploads/',
    })),
    missingTotalCount: 1,
    missingFiles: [
      {
        fileId: 'file-1',
        sizeMb: 5,
        uploadedAt: at,
        path: null,
        name: null,
        ownerLabel: null,
      },
    ],
    ...overrides,
  } as StorageScanReport
  render(
    createElement(StorageReview, {
      kind,
      report,
      blocked,
      controls: { run, disabled: false, storageDisabled },
      close: vi.fn(),
    })
  )
  return run
}

describe('Maintenance storage review', () => {
  it('requires an exact restore count and submits only the selected object', () => {
    const run = review('orphans', {
      suspectedRestore: true,
      restoreReasons: ['Check your backup.'],
    })
    fireEvent.click(screen.getByLabelText('Select all'))
    fireEvent.click(screen.getByRole('checkbox', { name: /one/ }))
    fireEvent.click(
      screen.getByRole('button', { name: 'Delete 1 object (2 KB)' })
    )
    const confirm = within(screen.getByRole('alertdialog'))
    expect(confirm.getByText(/2,048 bytes/)).toBeTruthy()
    expect(confirm.getByText(/Check your backup\./)).toBeTruthy()
    const input = confirm.getByLabelText('Type 1 to confirm')
    const submit = confirm.getByRole('button', { name: 'Delete 1 object' })
    fireEvent.change(input, { target: { value: '01' } })
    expect(submit.hasAttribute('disabled')).toBe(true)
    fireEvent.change(input, { target: { value: '1' } })
    fireEvent.click(submit)
    expect(run).toHaveBeenCalledExactlyOnceWith({
      action: 'delete_orphans',
      scanId: 'scan-1',
      candidateIds: ['two'],
      confirmCount: 1,
      typedConfirm: '1',
    })
  })

  it('removes only the selected database records after confirmation', () => {
    const run = review('missing')
    expect(screen.getByText('Path redacted')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Select all'))
    fireEvent.click(screen.getByRole('button', { name: 'Remove 1 record' }))
    expect(run).not.toHaveBeenCalled()
    const confirm = within(screen.getByRole('alertdialog'))
    expect(confirm.getByText(/database records only/)).toBeTruthy()
    fireEvent.click(confirm.getByRole('button', { name: 'Remove 1 record' }))
    expect(run).toHaveBeenCalledExactlyOnceWith({
      action: 'remove_missing_files',
      scanId: 'scan-1',
      fileIds: ['file-1'],
      confirmCount: 1,
    })
  })

  it('blocks missing-record removal when the volume might be unmounted', () => {
    review('missing', { suspectedUnmount: true })
    expect(screen.getByText(/Storage may be unmounted/)).toBeTruthy()
    expect(
      screen
        .getByRole('button', { name: 'Remove selected' })
        .hasAttribute('disabled')
    ).toBe(true)
    expect(screen.getByLabelText('Select all').hasAttribute('disabled')).toBe(
      true
    )
  })

  it.each(['Scan expired', 'Scan truncated', null])(
    'blocks deletion on a stale scan or disabled storage (%s)',
    (blocked) => {
      review('orphans', {}, blocked, blocked === null)
      expect(screen.getByLabelText('Select all').hasAttribute('disabled')).toBe(
        true
      )
      expect(
        screen
          .getByRole('button', { name: 'Delete selected' })
          .hasAttribute('disabled')
      ).toBe(true)
    }
  )
})
