import type { ReactNode } from 'react'

import {
  Check,
  Copy,
  File as FileIcon,
  Loader2,
  Pause,
  Play,
  RotateCw,
  X,
} from 'lucide-react'

import Image from '@/components/shared/image'
import { Button } from '@/components/ui/button'

import { LINK_FORMAT_NAMES, type LinkFormat } from '@/lib/uploads/link-formats'
import type { TrayFile, UploadTray } from '@/lib/uploads/tray'
import { cn } from '@/lib/utils'

import { fileExtension, progressOf } from './tray-display'
import { useLazyPreview } from './use-lazy-preview'

/** Both the dock and the upload page act on the same live tray entries. */
export function trayRow(tray: UploadTray, file: TrayFile) {
  const { key } = file
  return {
    file,
    liveFile: tray.fileFor(key),
    onPause: () => tray.pause(key),
    onResume: () => tray.resume(key),
    onCancel: () => tray.cancel(key),
    onRetry: () => tray.retry(key),
    onRemove: () => tray.remove(key),
  }
}

export type UploadRowProps = ReturnType<typeof trayRow> & {
  format: LinkFormat
  copied: boolean
  onCopy: (format: LinkFormat) => void
}

/** The dock and the Upload list share the thumbnail, controls and progress. */
export function UploadRow({
  small,
  children,
  afterCopy,
  ...props
}: UploadRowProps & {
  small?: boolean
  children: ReactNode
  afterCopy: ReactNode
}) {
  const { file, liveFile, copied } = props
  const { sending, paused, failed } = progressOf(file)
  const showBar = sending || (paused && file.uploaded > 0)
  return (
    <div
      className={cn(
        small
          ? 'group relative flex h-[52px] items-center gap-2.5 px-3 py-1.5 transition-colors hover:bg-muted/30'
          : 'relative flex min-h-[60px] items-center gap-3 px-3 py-2 transition-colors',
        failed && 'bg-destructive/5',
        copied && 'bg-primary/5'
      )}
    >
      <FileThumb file={file} liveFile={liveFile} small={small} />
      {children}
      <RowActions {...props} small={small}>
        {afterCopy}
      </RowActions>
      {showBar && <ProgressRail percent={file.progress} paused={paused} />}
    </div>
  )
}

/** The thin progress line along the bottom edge of a row or the dock. */
export function ProgressRail({
  percent,
  paused,
}: {
  percent: number
  paused: boolean
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'pointer-events-none absolute bottom-0 left-0 h-0.5 transition-[width] duration-200 ease-out',
        paused ? 'bg-muted-foreground/50' : 'bg-primary'
      )}
      style={{ width: `${percent}%` }}
    />
  )
}

function FileThumb({
  file,
  liveFile,
  small,
}: Pick<UploadRowProps, 'file' | 'liveFile'> & { small?: boolean }) {
  const [preview, onError] = useLazyPreview(file, liveFile)
  const ext = fileExtension(file.name)

  return (
    <div
      className={cn(
        'relative flex shrink-0 items-center justify-center overflow-hidden rounded-md border border-border/50 bg-muted/60 text-muted-foreground',
        small ? 'h-7 w-7' : 'h-9 w-9'
      )}
    >
      {preview ? (
        <Image
          src={preview}
          alt=""
          fill
          onError={onError}
          className="object-cover"
        />
      ) : ext ? (
        <span
          className={cn(
            'max-w-full truncate font-semibold tracking-tight',
            small ? 'text-[10px]' : 'text-xs'
          )}
        >
          {ext}
        </span>
      ) : (
        <FileIcon className={small ? 'h-3.5 w-3.5' : 'h-4 w-4'} />
      )}
    </div>
  )
}

export function RetryButton({ onClick }: { onClick: () => void }) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-7 px-2"
      onClick={onClick}
    >
      <RotateCw className="h-3.5 w-3.5" />
      Retry
    </Button>
  )
}

/** A row's buttons. `children` follow Copy once the file is in. */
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
  small,
  children,
}: Omit<UploadRowProps, 'liveFile'> & {
  small?: boolean
  children?: ReactNode
}) {
  const { sending, paused, finishing, going, failed } = progressOf(file)
  const box = small ? 'h-7 w-7' : 'h-8 w-8'
  const icon = small ? 'h-3.5 w-3.5' : 'h-4 w-4'
  const button = (
    Icon: typeof X,
    label: string,
    title: string,
    onClick: () => void
  ) => (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className={cn(
        box,
        (small || Icon === X) && 'text-muted-foreground hover:text-foreground'
      )}
      aria-label={`${label} ${file.name}`}
      title={title}
      onClick={onClick}
    >
      <Icon className={cn(icon, Icon === Check && 'text-success')} />
    </Button>
  )

  return (
    <div
      className={cn('flex shrink-0 items-center', small ? 'gap-0.5' : 'gap-1')}
    >
      {file.result && (
        <>
          {button(
            copied ? Check : Copy,
            `Copy ${LINK_FORMAT_NAMES[format].toLowerCase()} for`,
            copied ? 'Copied' : 'Copy',
            () => onCopy(format)
          )}
          {children}
        </>
      )}
      {failed && (
        <>
          {!file.final &&
            (small ? (
              button(RotateCw, 'Retry', 'Retry', onRetry)
            ) : (
              <RetryButton onClick={onRetry} />
            ))}
          {button(X, 'Remove', 'Remove from the list', onRemove)}
        </>
      )}
      {((sending && !finishing) || file.status === 'waiting') &&
        button(Pause, 'Pause', 'Pause', onPause)}
      {paused && button(Play, 'Resume', 'Resume', onResume)}
      {going &&
        (finishing ? (
          <span
            className={cn(
              box,
              'flex items-center justify-center text-muted-foreground'
            )}
          >
            <Loader2 className={cn(icon, 'animate-spin')} />
          </span>
        ) : (
          button(X, 'Cancel', 'Cancel', onCancel)
        ))}
    </div>
  )
}
