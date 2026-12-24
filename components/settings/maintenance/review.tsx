import { useId, useRef, useState } from 'react'

import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import {
  formDialogClassName,
  formDialogFooterClassName,
} from '@/components/shared/form-styles'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'

import {
  MAX_MISSING_REMOVE_BATCH,
  MAX_ORPHAN_DELETE_BATCH,
  type StorageScanReport,
} from '@/lib/maintenance/types'
import { cn, formatBytes, mbToBytes } from '@/lib/utils'

import { age, timestamp } from './format'
import { ActionButton, CheckRow, type Controls } from './shared'

export type ReviewKind = 'missing' | 'orphans'

export function MountWarning() {
  return (
    <Alert variant="destructive">
      <AlertTitle>
        Storage may be unmounted or pointing to the wrong bucket.
      </AlertTitle>
      <AlertDescription>
        Check the mount or bucket and scan again before removing records.
      </AlertDescription>
    </Alert>
  )
}

function candidates(report: StorageScanReport, kind: ReviewKind) {
  if (kind === 'orphans')
    return report.orphans.map((item) => ({
      id: item.id,
      path: item.path,
      category: item.category,
      bytes: item.size,
      at: item.modifiedAt,
      owner: null,
      name: null,
    }))
  return report.missingFiles.map((file) => ({
    id: file.fileId,
    path: file.path,
    category: null,
    bytes: Math.round(mbToBytes(file.sizeMb)),
    at: file.uploadedAt,
    owner: file.ownerLabel,
    name: file.name,
  }))
}

function pathBasename(path: string | null): string | null {
  if (!path) return null
  const idx = path.lastIndexOf('/')
  return idx >= 0 ? path.slice(idx + 1) : path
}

function Candidate({
  item,
  scannedAt,
}: {
  item: ReturnType<typeof candidates>[number]
  scannedAt: string
}) {
  const title = item.name ?? pathBasename(item.path)
  return (
    <>
      <span className="min-w-0 flex-1 space-y-1">
        {title && (
          <span className="block break-words font-medium">{title}</span>
        )}
        <span
          title={item.path ?? undefined}
          className="block break-all font-mono text-xs text-muted-foreground"
        >
          {item.path ?? 'Path redacted'}
        </span>
        <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {item.category && (
            <Badge className="capitalize">{item.category}</Badge>
          )}
          {item.owner}
          <time dateTime={item.at} title={timestamp(item.at)}>
            {age(item.at, scannedAt)} old at scan
          </time>
        </span>
      </span>
      <span className="shrink-0 text-xs">{formatBytes(item.bytes)}</span>
    </>
  )
}

function removalLabel(orphans: boolean, count: number) {
  if (count === 0) return orphans ? 'Delete selected' : 'Remove selected'
  return orphans
    ? `Delete ${count} ${count === 1 ? 'object' : 'objects'}`
    : `Remove ${count} ${count === 1 ? 'record' : 'records'}`
}

function deletionSize(bytes: number) {
  return `${bytes.toLocaleString()} ${bytes === 1 ? 'byte' : 'bytes'}${bytes >= 1024 ? ` (${formatBytes(bytes)})` : ''}`
}

function ConfirmRemoval({
  orphans,
  count,
  bytes,
  report,
  disabled,
  submit,
}: {
  orphans: boolean
  count: number
  bytes: number
  report: StorageScanReport
  disabled: boolean
  submit: (typedConfirm?: string) => void
}) {
  const id = useId()
  const [typed, setTyped] = useState('')
  const confirmRestore = orphans && report.suspectedRestore
  const label = removalLabel(orphans, count)
  return (
    <ConfirmDialog
      trigger={
        <ActionButton variant="destructive" disabled={disabled}>
          {orphans && count > 0 ? `${label} (${formatBytes(bytes)})` : label}
        </ActionButton>
      }
      onOpenChange={() => setTyped('')}
      disabled={disabled || (confirmRestore && typed !== String(count))}
      title={`${label}?`}
      description={
        orphans
          ? `${deletionSize(bytes)} in total. Flare re-verifies each object before deleting. This cannot be undone.`
          : 'This deletes database records only. It cannot recover missing file bytes. This cannot be undone.'
      }
      confirmLabel={label}
      destructive
      onConfirm={() => submit(confirmRestore ? typed : undefined)}
    >
      {confirmRestore && (
        <>
          <Alert variant="warning">
            <AlertTitle>Possible database restore</AlertTitle>
            <AlertDescription>
              {report.restoreReasons.join(' ')} Check your backup before
              deleting.
            </AlertDescription>
          </Alert>
          <div className="space-y-2">
            <label htmlFor={id} className="text-sm font-medium">
              Type {count} to confirm
            </label>
            <Input
              id={id}
              className="min-h-11 sm:min-h-9"
              inputMode="numeric"
              autoComplete="off"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
            />
          </div>
        </>
      )}
    </ConfirmDialog>
  )
}

function CandidateList({
  items,
  scannedAt,
  total,
  limit,
  unavailable,
  selected,
  count,
  setSelected,
}: {
  items: ReturnType<typeof candidates>
  scannedAt: string
  total: number
  limit: number
  unavailable: boolean
  count: number
  selected: Set<string>
  setSelected: (next: Set<string>) => void
}) {
  const batch = items.slice(0, limit)
  const all = batch.length > 0 && batch.every((item) => selected.has(item.id))

  return (
    <div className="min-h-0 overflow-y-auto px-1">
      {total > items.length && (
        <p className="text-sm text-muted-foreground">
          Showing {items.length} of {total}. Scan again after cleanup to see
          more.
        </p>
      )}
      <CheckRow
        disabled={unavailable || !items.length}
        checked={all}
        onChange={(checked) =>
          setSelected(new Set(checked ? batch.map((item) => item.id) : []))
        }
      >
        {items.length > limit
          ? `Select first ${limit} (batch limit)`
          : 'Select all'}
      </CheckRow>
      <ul className="divide-y border-y">
        {items.map((item) => (
          <li key={item.id}>
            <CheckRow
              disabled={
                unavailable || (!selected.has(item.id) && count >= limit)
              }
              checked={selected.has(item.id)}
              onChange={(checked) => {
                const next = new Set(selected)
                if (checked) next.add(item.id)
                else next.delete(item.id)
                setSelected(next)
              }}
            >
              <Candidate item={item} scannedAt={scannedAt} />
            </CheckRow>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function StorageReview({
  report,
  kind,
  blocked,
  controls,
  close,
}: {
  report: StorageScanReport
  kind: ReviewKind
  blocked: string | null
  controls: Controls
  close: () => void
}) {
  const opener = useRef<HTMLElement | null>(null)
  const [selected, setSelected] = useState(new Set<string>())
  const orphans = kind === 'orphans'
  const limit = orphans ? MAX_ORPHAN_DELETE_BATCH : MAX_MISSING_REMOVE_BATCH
  const total = orphans ? report.orphansTotalCount : report.missingTotalCount
  const items = candidates(report, kind)
  const chosen = items.filter((item) => selected.has(item.id))
  const ids = chosen.map((item) => item.id)
  const bytes = chosen.reduce((sum, item) => sum + item.bytes, 0)
  const count = ids.length
  const unavailable =
    controls.storageDisabled ||
    !!blocked ||
    report.suspectedUnmount ||
    (!orphans && report.missingCheckSkipped)
  const disabled = unavailable || !count || count > limit

  function submit(typedConfirm?: string) {
    if (disabled) return
    const base = { scanId: report.scanId, confirmCount: count }
    controls.run(
      orphans
        ? { action: 'delete_orphans', ...base, candidateIds: ids, typedConfirm }
        : { action: 'remove_missing_files', ...base, fileIds: ids }
    )
    close()
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogContent
        onOpenAutoFocus={() => {
          if (document.activeElement instanceof HTMLElement)
            opener.current = document.activeElement
        }}
        onCloseAutoFocus={(event) => {
          if (opener.current?.isConnected) {
            event.preventDefault()
            opener.current.focus()
          }
        }}
        className={cn(
          formDialogClassName,
          'max-w-2xl tabular-nums [overflow-wrap:anywhere] max-sm:[&>button]:size-11'
        )}
      >
        <DialogHeader>
          <DialogTitle>
            {orphans ? 'Orphaned objects' : 'Missing objects'}
          </DialogTitle>
          <DialogDescription>
            {orphans
              ? 'No database record points to these objects.'
              : 'These records point to files the scan couldn’t find.'}{' '}
            {report.targetSummary} · {timestamp(report.scannedAt)}
          </DialogDescription>
        </DialogHeader>
        {report.suspectedUnmount && <MountWarning />}
        {blocked && (
          <Alert variant="warning">
            <AlertDescription>{blocked}</AlertDescription>
          </Alert>
        )}
        <CandidateList
          items={items}
          scannedAt={report.scannedAt}
          total={total}
          limit={limit}
          unavailable={unavailable}
          count={count}
          selected={selected}
          setSelected={setSelected}
        />
        <DialogFooter className={formDialogFooterClassName}>
          <DialogClose asChild>
            <ActionButton>Cancel</ActionButton>
          </DialogClose>
          <ConfirmRemoval
            key={count}
            orphans={orphans}
            count={count}
            bytes={bytes}
            report={report}
            disabled={disabled}
            submit={submit}
          />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
