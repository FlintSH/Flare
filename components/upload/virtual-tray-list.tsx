'use client'

import { useLayoutEffect, useRef, useState } from 'react'

import { useWindowVirtualizer } from '@tanstack/react-virtual'
import {
  AlertCircle,
  Check,
  Clock,
  Copy,
  File as FileIcon,
  Folder,
  KeyRound,
  Loader2,
  Lock,
  Pause,
  Play,
  RotateCw,
  X,
} from 'lucide-react'

import Image from '@/components/shared/image'
import { Button } from '@/components/ui/button'

import { LINK_FORMAT_NAMES } from '@/lib/uploads/link-formats'
import type { TrayFile } from '@/lib/uploads/tray'
import { cn } from '@/lib/utils'

import {
  endingOf,
  fileExtension,
  progressLine,
  progressOf,
} from './tray-display'
import {
  EndFirst,
  TileName,
  TrayFileMenu,
  type TrayItemProps,
} from './tray-tile'
import { useLazyPreview } from './use-lazy-preview'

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
  const { file, liveFile, copied } = props
  const { sending, paused, failed } = progressOf(file)
  const showBar = sending || (paused && file.uploaded > 0)

  return (
    <div
      className={cn(
        'relative flex min-h-[60px] items-center gap-3 px-3 py-2 transition-colors motion-reduce:transition-none',
        failed && 'bg-destructive/5',
        copied && 'bg-primary/5'
      )}
    >
      <RowThumb file={file} liveFile={liveFile} />

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <div className="min-w-0 truncate">
            <TileName file={file} />
          </div>
          {file.result && file.outcome && <RowBadges outcome={file.outcome} />}
        </div>
        <RowStatusLine file={file} />
      </div>

      <RowActions {...props} />

      {showBar && (
        <span
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute bottom-0 left-0 h-0.5 transition-[width] duration-200 ease-out motion-reduce:transition-none',
            paused ? 'bg-muted-foreground/50' : 'bg-primary'
          )}
          style={{ width: `${file.progress}%` }}
        />
      )}
    </div>
  )
}

function RowThumb({
  file,
  liveFile,
}: {
  file: TrayFile
  liveFile: File | null
}) {
  const preview = useLazyPreview(file, liveFile)
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null)
  const showPreview = Boolean(preview && brokenUrl !== preview)
  const ext = fileExtension(file.name)

  return (
    <div className="relative flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border/50 bg-muted/60">
      {showPreview && preview ? (
        <Image
          src={preview}
          alt=""
          fill
          unoptimized
          sizes="36px"
          onError={() => setBrokenUrl(preview)}
          className="object-cover"
        />
      ) : ext ? (
        <span className="max-w-full truncate text-xs font-semibold tracking-tight text-muted-foreground">
          {ext}
        </span>
      ) : (
        <FileIcon
          className="h-4 w-4 text-muted-foreground"
          aria-hidden="true"
        />
      )}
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
          <Folder className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span className="truncate">{file.folderPath}</span>
        </span>
      )}
      {failed ? (
        <span
          className="inline-flex min-w-0 flex-1 items-center gap-1 truncate text-destructive"
          title={file.reason}
        >
          <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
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

function RowActions({
  file,
  format,
  copied,
  onCopy,
  onPause,
  onResume,
  onCancel,
  onRetry,
  onRemove,
  onDelete,
  onMakePrivate,
}: TrayItemProps) {
  const { sending, paused, finishing, going, failed } = progressOf(file)
  const canPause = (sending && !finishing) || file.status === 'waiting'

  if (file.result) {
    return (
      <div className="flex shrink-0 items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-8 w-8"
          aria-label={`Copy ${LINK_FORMAT_NAMES[format].toLowerCase()} for ${file.name}`}
          title={copied ? 'Copied' : 'Copy'}
          onClick={() => onCopy(format)}
        >
          {copied ? (
            <Check className="h-4 w-4 text-success" aria-hidden="true" />
          ) : (
            <Copy className="h-4 w-4" aria-hidden="true" />
          )}
        </Button>
        <TrayFileMenu
          file={file}
          format={format}
          onCopy={onCopy}
          onDelete={onDelete}
          onMakePrivate={onMakePrivate}
          compact
        />
      </div>
    )
  }

  if (failed) {
    return (
      <div className="flex shrink-0 items-center gap-1">
        {!file.final && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 px-2"
            onClick={onRetry}
          >
            <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
            Retry
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-8 w-8 text-muted-foreground"
          aria-label={`Remove ${file.name}`}
          title="Remove from the list"
          onClick={onRemove}
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
    )
  }

  return (
    <div className="flex shrink-0 items-center gap-1">
      {canPause && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-8 w-8"
          aria-label={`Pause ${file.name}`}
          title="Pause"
          onClick={onPause}
        >
          <Pause className="h-4 w-4" aria-hidden="true" />
        </Button>
      )}
      {paused && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-8 w-8"
          aria-label={`Resume ${file.name}`}
          title="Resume"
          onClick={onResume}
        >
          <Play className="h-4 w-4" aria-hidden="true" />
        </Button>
      )}
      {going &&
        (finishing ? (
          <span className="flex h-8 w-8 items-center justify-center text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          </span>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-muted-foreground"
            aria-label={`Cancel ${file.name}`}
            title="Cancel"
            onClick={onCancel}
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        ))}
    </div>
  )
}

function RowBadges({ outcome }: { outcome: NonNullable<TrayFile['outcome']> }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground">
      {outcome.visibility === 'PRIVATE' && (
        <span title="Private">
          <Lock className="h-3 w-3" aria-hidden="true" />
          <span className="sr-only">Private</span>
        </span>
      )}
      {outcome.password && (
        <span title="Password">
          <KeyRound className="h-3 w-3" aria-hidden="true" />
          <span className="sr-only">Password</span>
        </span>
      )}
      {outcome.expires && (
        <span title={outcome.expires}>
          <Clock className="h-3 w-3" aria-hidden="true" />
          <span className="sr-only">{outcome.expires}</span>
        </span>
      )}
    </span>
  )
}
