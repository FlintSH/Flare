import { useLayoutEffect, useRef, useState } from 'react'

import { useWindowVirtualizer } from '@tanstack/react-virtual'
import { AlertCircle, Folder } from 'lucide-react'

import type { TrayFile } from '@/lib/uploads/tray'
import { cn } from '@/lib/utils'

import { endingOf, progressLine, progressOf } from './tray-display'
import {
  Badges,
  EndFirst,
  TileName,
  TrayFileMenu,
  type TrayItemProps,
} from './tray-tile'
import { FileThumb, ProgressRail, RowActions } from './upload-row'

const ROW_HEIGHT = 60

/**
 * Window-virtualized transfer rows for large uploads (such as a 1,000-file
 * folder). Only the ~20 rows currently in the viewport mount in the DOM, so
 * scrolling stays smooth and memory stays flat.
 */
export function VirtualTrayList({
  files,
  rowProps,
}: {
  files: readonly TrayFile[]
  rowProps: (file: TrayFile) => TrayItemProps
}) {
  'use no memo'
  const container = useRef<HTMLDivElement>(null)
  const [scrollMargin, setScrollMargin] = useState(0)

  useLayoutEffect(() => {
    const element = container.current
    if (!element) return
    const update = () => {
      const top = element.getBoundingClientRect().top + window.scrollY
      setScrollMargin((prev) => (Math.abs(prev - top) < 1 ? prev : top))
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    window.addEventListener('resize', update)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [])

  const virtualizer = useWindowVirtualizer({
    count: files.length,
    estimateSize: () => ROW_HEIGHT,
    overscan: 8,
    scrollMargin,
    getItemKey: (index) => files[index]?.key ?? index,
  })

  const items = virtualizer.getVirtualItems()

  return (
    <div
      ref={container}
      className="overflow-hidden rounded-xl border border-border bg-card"
    >
      {/* react-doctor-disable-next-line react-doctor/prefer-tag-over-role -- virtualized positioned row wrappers sit between the list and its items */}
      <div
        role="list"
        aria-label="Uploaded files"
        className="relative w-full"
        style={{ height: virtualizer.getTotalSize() }}
      >
        {items.map((virtualRow) => {
          const file = files[virtualRow.index]
          if (!file) return null
          return (
            // react-doctor-disable-next-line react-doctor/prefer-tag-over-role -- virtualized listitem inside role="list"
            <div
              key={virtualRow.key}
              role="listitem"
              aria-posinset={virtualRow.index + 1}
              aria-setsize={files.length}
              data-index={virtualRow.index}
              ref={virtualizer.measureElement}
              className="absolute left-0 top-0 w-full border-b border-border/50 last:border-b-0"
              style={{
                transform: `translateY(${virtualRow.start - scrollMargin}px)`,
              }}
            >
              <TrayRow {...rowProps(file)} />
            </div>
          )
        })}
      </div>
    </div>
  )
}

function TrayRow(props: TrayItemProps) {
  const { file, liveFile, format, copied, onCopy } = props
  const { sending, paused, failed } = progressOf(file)
  const showBar = sending || (paused && file.uploaded > 0)

  return (
    <div
      className={cn(
        'relative flex min-h-[60px] items-center gap-3 px-3 py-2 transition-colors',
        failed && 'bg-destructive/5',
        copied && 'bg-primary/5'
      )}
    >
      <FileThumb file={file} liveFile={liveFile} />

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <div className="min-w-0 truncate">
            <TileName file={file} />
          </div>
          <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground">
            <Badges file={file} />
          </span>
        </div>
        <RowStatusLine file={file} />
      </div>

      <RowActions {...props}>
        <TrayFileMenu
          file={file}
          format={format}
          onCopy={onCopy}
          onDelete={props.onDelete}
          onMakePrivate={props.onMakePrivate}
          compact
        />
      </RowActions>

      {showBar && <ProgressRail percent={file.progress} paused={paused} />}
    </div>
  )
}

function RowStatusLine({ file }: { file: TrayFile }) {
  const { sending, finishing, failed } = progressOf(file)
  return (
    <div className="mt-0.5 flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
      {file.folderPath && (
        <span
          className="hidden max-w-[45%] items-center gap-1 truncate sm:inline-flex"
          title={file.folderPath}
        >
          <Folder className="h-3 w-3 shrink-0" />
          <span className="truncate">{file.folderPath}</span>
        </span>
      )}
      {failed ? (
        <span
          className="inline-flex min-w-0 flex-1 items-center gap-1 truncate text-destructive"
          title={file.reason}
        >
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{file.reason}</span>
        </span>
      ) : file.result ? (
        <span className="flex min-w-0 flex-1" title={file.result.link}>
          <EndFirst text={endingOf(file.result.link)} />
        </span>
      ) : (
        <span className="truncate tabular-nums">
          {progressLine(file)}
          {sending && !file.retrying && !finishing && ` · ${file.progress}%`}
        </span>
      )}
    </div>
  )
}
