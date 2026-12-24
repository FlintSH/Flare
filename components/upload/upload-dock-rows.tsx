import { useState } from 'react'

import { AlertCircle, CheckCircle2, Folder } from 'lucide-react'

import { openFileSheet } from '@/lib/client/file-sheet'
import type { TrayFile } from '@/lib/uploads/tray'
import { cn, formatBytes } from '@/lib/utils'

import { progressLine, progressOf } from './tray-display'
import { UploadFilename } from './upload-filename'
import {
  FileThumb,
  ProgressRail,
  RowActions,
  type UploadRowProps,
} from './upload-row'

const DOCK_ROW_HEIGHT = 52
const DOCK_VIEWPORT_HEIGHT = 268
const DOCK_OVERSCAN = 4

/**
 * Scroll-virtualized list of uploads inside the corner dock so even a
 * 1,000-file folder dropped onto any page stays responsive with ~14 DOM rows.
 */
export function UploadDockList({
  files,
  canViewFiles,
  rowProps,
}: {
  files: readonly TrayFile[]
  canViewFiles: boolean
  rowProps: (file: TrayFile) => UploadRowProps
}) {
  const [scrollTop, setScrollTop] = useState(0)

  if (!files.length) return null

  const totalHeight = files.length * DOCK_ROW_HEIGHT
  const maxScroll = Math.max(0, totalHeight - DOCK_VIEWPORT_HEIGHT)
  const clampedScroll = Math.min(scrollTop, maxScroll)
  const startIndex = Math.max(
    0,
    Math.floor(clampedScroll / DOCK_ROW_HEIGHT) - DOCK_OVERSCAN
  )
  const visibleCount =
    Math.ceil(DOCK_VIEWPORT_HEIGHT / DOCK_ROW_HEIGHT) + DOCK_OVERSCAN * 2
  const endIndex = Math.min(files.length, startIndex + visibleCount)

  const visibleItems: { file: TrayFile; index: number }[] = []
  for (let index = startIndex; index < endIndex; index++) {
    const file = files[index]
    if (file) visibleItems.push({ file, index })
  }

  return (
    <div
      onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
      className="max-h-[268px] overflow-y-auto overscroll-contain"
    >
      <ul
        aria-label="Current uploads"
        className="relative m-0 w-full list-none p-0"
        style={{ height: `${totalHeight}px` }}
      >
        {visibleItems.map(({ file, index }) => (
          <li
            key={file.key}
            data-index={index}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              height: `${DOCK_ROW_HEIGHT}px`,
              transform: `translateY(${index * DOCK_ROW_HEIGHT}px)`,
            }}
            className="border-b border-border/40 last:border-b-0"
          >
            <DockRow {...rowProps(file)} canViewFiles={canViewFiles} />
          </li>
        ))}
      </ul>
    </div>
  )
}

function DockRow({
  canViewFiles,
  ...props
}: UploadRowProps & { canViewFiles: boolean }) {
  const { file, liveFile, copied } = props
  const { sending, paused, failed } = progressOf(file)
  const showBar = sending || (paused && file.uploaded > 0)

  return (
    <div
      className={cn(
        'group relative flex h-[52px] items-center gap-2.5 px-3 py-1.5 transition-colors hover:bg-muted/30',
        failed && 'bg-destructive/5',
        copied && 'bg-primary/5'
      )}
    >
      <FileThumb file={file} liveFile={liveFile} small />
      <DockRowBody file={file} canViewFiles={canViewFiles} />
      <RowActions {...props} small>
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success" />
      </RowActions>
      {showBar && <ProgressRail percent={file.progress} paused={paused} />}
    </div>
  )
}

function DockRowBody({
  file,
  canViewFiles,
}: {
  file: TrayFile
  canViewFiles: boolean
}) {
  const { sending, finishing, failed } = progressOf(file)
  const openUploaded = () => {
    if (!file.result) return
    if (canViewFiles && file.result.id) openFileSheet(file.result.id)
    else window.open(file.result.link, '_blank', 'noopener,noreferrer')
  }

  return (
    <div className="min-w-0 flex-1">
      {file.result ? (
        <button
          type="button"
          onClick={openUploaded}
          title={file.name}
          className="block w-full text-left text-xs font-semibold text-foreground outline-none hover:underline focus-visible:underline"
        >
          <UploadFilename name={file.name} />
        </button>
      ) : (
        <p
          className="truncate text-xs font-semibold text-foreground"
          title={file.name}
        >
          <UploadFilename name={file.name} />
        </p>
      )}
      <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        {failed ? (
          <span
            className="inline-flex min-w-0 items-center gap-1 truncate text-destructive"
            title={file.reason}
          >
            <AlertCircle className="h-3 w-3 shrink-0" />
            <span className="truncate">{file.reason}</span>
          </span>
        ) : file.result ? (
          file.folderPath ? (
            <span
              className="inline-flex min-w-0 items-center gap-1 truncate"
              title={file.folderPath}
            >
              <Folder className="h-2.5 w-2.5 shrink-0" />
              <span className="truncate">{file.folderPath}</span>
            </span>
          ) : (
            <span className="tabular-nums">{formatBytes(file.size)}</span>
          )
        ) : file.status === 'held' ? (
          <span className="truncate" title={file.reason}>
            {file.reason ?? 'Not uploaded yet'}
          </span>
        ) : (
          <span className="truncate tabular-nums">
            {progressLine(file)}
            {sending && !file.retrying && !finishing && ` · ${file.progress}%`}
          </span>
        )}
      </div>
    </div>
  )
}
