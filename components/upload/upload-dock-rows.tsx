'use client'

import { useState } from 'react'

import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  File as FileIcon,
  Folder,
  Loader2,
  Pause,
  Play,
  RotateCw,
  X,
} from 'lucide-react'

import Image from '@/components/shared/image'
import { Button } from '@/components/ui/button'

import { openFileSheet } from '@/lib/client/file-sheet'
import { LINK_FORMAT_NAMES, type LinkFormat } from '@/lib/uploads/link-formats'
import type { TrayFile, UploadTray } from '@/lib/uploads/tray'
import { cn, formatBytes } from '@/lib/utils'

import { fileExtension, progressLine, progressOf } from './tray-display'
import { UploadFilename } from './upload-filename'
import { useLazyPreview } from './use-lazy-preview'

const DOCK_ROW_HEIGHT = 52
const DOCK_VIEWPORT_HEIGHT = 268
const DOCK_OVERSCAN = 4

export interface DockRowCallbacks {
  readonly format: LinkFormat
  readonly copiedKeys: ReadonlySet<number>
  readonly canViewFiles: boolean
  readonly onCopyFile: (file: TrayFile) => void
  readonly onPause: (key: number) => void
  readonly onResume: (key: number) => void
  readonly onCancel: (key: number) => void
  readonly onRetry: (key: number) => void
  readonly onRemove: (key: number) => void
}

/**
 * Scroll-virtualized list of uploads inside the corner dock so even a
 * 1,000-file folder dropped onto any page stays responsive with ~14 DOM rows.
 */
export function UploadDockList({
  files,
  tray,
  callbacks,
}: {
  files: readonly TrayFile[]
  tray: UploadTray
  callbacks: DockRowCallbacks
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
            <DockRow
              file={file}
              liveFile={tray.fileFor(file.key)}
              callbacks={callbacks}
            />
          </li>
        ))}
      </ul>
    </div>
  )
}

function DockRow({
  file,
  liveFile,
  callbacks,
}: {
  file: TrayFile
  liveFile: File | null
  callbacks: DockRowCallbacks
}) {
  const { sending, paused, failed } = progressOf(file)
  const copied = callbacks.copiedKeys.has(file.key)
  const showBar = sending || (paused && file.uploaded > 0)

  return (
    <div
      className={cn(
        'group relative flex h-[52px] items-center gap-2.5 px-3 py-1.5 transition-colors hover:bg-muted/30 motion-reduce:transition-none',
        failed && 'bg-destructive/5',
        copied && 'bg-primary/5'
      )}
    >
      <DockRowThumb file={file} liveFile={liveFile} />
      <DockRowBody file={file} canViewFiles={callbacks.canViewFiles} />
      <DockRowActions file={file} copied={copied} callbacks={callbacks} />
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

function DockRowThumb({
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
    <div className="relative flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border/50 bg-muted/60">
      {showPreview && preview ? (
        <Image
          src={preview}
          alt=""
          fill
          unoptimized
          sizes="28px"
          onError={() => setBrokenUrl(preview)}
          className="object-cover"
        />
      ) : ext ? (
        <span className="max-w-full truncate text-[10px] font-semibold tracking-tight text-muted-foreground">
          {ext}
        </span>
      ) : (
        <FileIcon
          className="h-3.5 w-3.5 text-muted-foreground"
          aria-hidden="true"
        />
      )}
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
            <AlertCircle className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="truncate">{file.reason}</span>
          </span>
        ) : file.result ? (
          file.folderPath ? (
            <span
              className="inline-flex min-w-0 items-center gap-1 truncate"
              title={file.folderPath}
            >
              <Folder className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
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

function DockRowActions({
  file,
  copied,
  callbacks,
}: {
  file: TrayFile
  copied: boolean
  callbacks: DockRowCallbacks
}) {
  const { sending, paused, finishing, going, failed } = progressOf(file)
  const canPause = (sending && !finishing) || file.status === 'waiting'

  if (file.result) {
    return (
      <div className="flex shrink-0 items-center gap-0.5">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-7 w-7 text-muted-foreground hover:text-foreground"
          aria-label={`Copy ${LINK_FORMAT_NAMES[callbacks.format].toLowerCase()} for ${file.name}`}
          title={copied ? 'Copied' : 'Copy link'}
          onClick={() => callbacks.onCopyFile(file)}
        >
          {copied ? (
            <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" />
          ) : (
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </Button>
        <CheckCircle2
          className="h-3.5 w-3.5 shrink-0 text-success"
          aria-hidden="true"
        />
      </div>
    )
  }

  if (failed) {
    return (
      <div className="flex shrink-0 items-center gap-0.5">
        {!file.final && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            aria-label={`Retry ${file.name}`}
            title="Retry"
            onClick={() => callbacks.onRetry(file.key)}
          >
            <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-7 w-7 text-muted-foreground hover:text-foreground"
          aria-label={`Remove ${file.name}`}
          title="Remove"
          onClick={() => callbacks.onRemove(file.key)}
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      </div>
    )
  }

  return (
    <div className="flex shrink-0 items-center gap-0.5">
      {canPause && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-7 w-7 text-muted-foreground hover:text-foreground"
          aria-label={`Pause ${file.name}`}
          title="Pause"
          onClick={() => callbacks.onPause(file.key)}
        >
          <Pause className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      )}
      {paused && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-7 w-7 text-muted-foreground hover:text-foreground"
          aria-label={`Resume ${file.name}`}
          title="Resume"
          onClick={() => callbacks.onResume(file.key)}
        >
          <Play className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      )}
      {going &&
        (finishing ? (
          <span className="flex h-7 w-7 items-center justify-center text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          </span>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-7 w-7 text-muted-foreground hover:text-foreground"
            aria-label={`Cancel ${file.name}`}
            title="Cancel"
            onClick={() => callbacks.onCancel(file.key)}
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        ))}
    </div>
  )
}
