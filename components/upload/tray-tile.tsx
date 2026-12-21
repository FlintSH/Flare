import { type ComponentPropsWithoutRef, forwardRef, useState } from 'react'

import {
  AlertCircle,
  ArrowUpRight,
  Check,
  Clock,
  Copy,
  EyeOff,
  File as FileIcon,
  Folder,
  KeyRound,
  Loader2,
  Lock,
  MoreHorizontal,
  Pause,
  Play,
  RotateCw,
  Trash2,
  X,
} from 'lucide-react'

import Image from '@/components/shared/image'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

import { openFileSheet } from '@/lib/client/file-sheet'
import { allows } from '@/lib/permissions/actions'
import {
  LINK_FORMATS,
  LINK_FORMAT_NAMES,
  type LinkFormat,
} from '@/lib/uploads/link-formats'
import type { TrayFile } from '@/lib/uploads/tray'
import { cn } from '@/lib/utils'

import { usePermissions } from '@/hooks/use-permissions'

import {
  endingOf,
  fileExtension,
  progressLine,
  progressOf,
} from './tray-display'
import { UploadFilename } from './upload-filename'
import { useLazyPreview } from './use-lazy-preview'

/**
 * A button over the picture: small to look at, with a larger target around
 * it, so it covers little of the picture on a phone.
 */
const OverlayButton = forwardRef<
  HTMLButtonElement,
  ComponentPropsWithoutRef<'button'> & { icon: typeof X }
>(function OverlayButton({ icon: Icon, className, ...props }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      className={cn(
        'group/overlay -m-1.5 flex h-10 w-10 items-center justify-center rounded-full outline-none',
        className
      )}
      {...props}
    >
      <span className="flex h-7 w-7 items-center justify-center rounded-full border border-border/40 bg-background/85 shadow-sm backdrop-blur-sm transition-colors group-hover/overlay:bg-background group-focus-visible/overlay:ring-2 group-focus-visible/overlay:ring-ring group-data-[state=open]/overlay:bg-accent motion-reduce:transition-none">
        <Icon className="h-4 w-4" aria-hidden="true" />
      </span>
    </button>
  )
})

/**
 * A link's ending, cut at its start, so the suffix that tells two apart and
 * the extension stay in view.
 */
export function EndFirst({ text }: { text: string }) {
  return (
    <span className="min-w-0 truncate [direction:rtl]">
      <bdi dir="ltr">{text}</bdi>
    </span>
  )
}

/** Over the picture, in the same style as the library's cards. */
const overlayChip =
  'inline-flex h-6 items-center gap-1 rounded-md border border-border/40 bg-background/90 px-1.5 text-xs font-medium tracking-normal tabular-nums backdrop-blur-sm'

export type TrayItemProps = {
  file: TrayFile
  liveFile: File | null
  format: LinkFormat
  copied: boolean
  onCopy: (format: LinkFormat) => void
  onPause: () => void
  onResume: () => void
  onCancel: () => void
  onRetry: () => void
  onRemove: () => void
  /** Missing when the role can't delete files or the server sent no ID. */
  onDelete?: () => void
  /** Missing unless the file is public and the role can change that. */
  onMakePrivate?: () => void
}

/**
 * One file on the Upload page, as a card like the library's: its picture,
 * then its name and link. While it is sent a bar runs along the picture.
 */
export function TrayTile({
  file,
  liveFile,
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
  const failed = file.status === 'failed'

  return (
    <li
      className={cn(
        'relative flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card transition-shadow motion-reduce:transition-none',
        failed && 'border-destructive/60',
        copied && 'ring-2 ring-primary/50'
      )}
    >
      <TilePicture
        file={file}
        liveFile={liveFile}
        format={format}
        onCopy={onCopy}
        onPause={onPause}
        onResume={onResume}
        onCancel={onCancel}
        onRemove={onRemove}
        onDelete={onDelete}
        onMakePrivate={onMakePrivate}
      />
      <div className="flex min-h-[3.75rem] flex-1 flex-col border-t border-border/40 px-2.5 py-2 sm:px-3">
        <TileName file={file} />
        {file.folderPath && (
          <p
            className="flex items-center gap-1 truncate text-xs text-muted-foreground"
            title={file.folderPath}
          >
            <Folder className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="truncate">{file.folderPath}</span>
          </p>
        )}
        <TileStatus
          file={file}
          format={format}
          copied={copied}
          onCopy={onCopy}
          onRetry={onRetry}
        />
      </div>
    </li>
  )
}

/** The file's picture, with its controls and progress over it. */
function TilePicture({
  file,
  liveFile,
  format,
  onCopy,
  onPause,
  onResume,
  onCancel,
  onRemove,
  onDelete,
  onMakePrivate,
}: Omit<TrayItemProps, 'copied' | 'onRetry'>) {
  const { sending, paused } = progressOf(file)

  return (
    <div className="relative aspect-[4/3] shrink-0 overflow-hidden bg-muted/60">
      <TileMedia file={file} liveFile={liveFile} />
      <TileTopControls
        file={file}
        format={format}
        onCopy={onCopy}
        onPause={onPause}
        onResume={onResume}
        onCancel={onCancel}
        onRemove={onRemove}
        onDelete={onDelete}
        onMakePrivate={onMakePrivate}
      />
      <TileBottomBadges file={file} />
      {(sending || (paused && file.uploaded > 0)) && (
        <TileProgressBar file={file} paused={paused} />
      )}
    </div>
  )
}

function TileMedia({
  file,
  liveFile,
}: {
  file: TrayFile
  liveFile: File | null
}) {
  const { sending } = progressOf(file)
  const ext = fileExtension(file.name)
  const preview = useLazyPreview(file, liveFile)
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null)
  const showPreview = Boolean(preview && brokenUrl !== preview)

  if (showPreview && preview) {
    return (
      <Image
        src={preview}
        alt=""
        fill
        unoptimized
        sizes="(min-width: 1024px) 20vw, (min-width: 640px) 33vw, 50vw"
        onError={() => setBrokenUrl(preview)}
        className={cn(
          'object-cover transition-opacity motion-reduce:transition-none',
          !file.result && (sending ? 'opacity-70' : 'opacity-40')
        )}
      />
    )
  }

  return (
    <div className="flex h-full flex-col items-center justify-center gap-2">
      <FileIcon className="h-9 w-9 text-muted-foreground" aria-hidden="true" />
      {ext && (
        <span className="rounded-md border border-border bg-background/60 px-1.5 py-0.5 text-xs font-medium text-muted-foreground">
          {ext}
        </span>
      )}
    </div>
  )
}

function TileTopControls({
  file,
  format,
  onCopy,
  onPause,
  onResume,
  onCancel,
  onRemove,
  onDelete,
  onMakePrivate,
}: Omit<TrayItemProps, 'liveFile' | 'copied' | 'onRetry'>) {
  const { status, name, result } = file
  const { sending, paused, finishing, going, failed } = progressOf(file)
  const canPause = (sending && !finishing) || status === 'waiting'

  return (
    <div className="absolute right-2 top-2 flex gap-1.5">
      {canPause && (
        <OverlayButton
          icon={Pause}
          aria-label={`Pause ${name}`}
          title="Pause"
          onClick={onPause}
        />
      )}
      {paused && (
        <OverlayButton
          icon={Play}
          aria-label={`Resume ${name}`}
          title="Resume"
          onClick={onResume}
        />
      )}
      {going &&
        (finishing ? (
          <span className={overlayChip}>
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          </span>
        ) : (
          <OverlayButton
            icon={X}
            aria-label={`Cancel ${name}`}
            title="Cancel"
            onClick={onCancel}
          />
        ))}
      {failed && (
        <OverlayButton
          icon={X}
          aria-label={`Remove ${name}`}
          title="Remove from the list"
          onClick={onRemove}
        />
      )}
      {result && (
        <TrayFileMenu
          file={file}
          format={format}
          onCopy={onCopy}
          onDelete={onDelete}
          onMakePrivate={onMakePrivate}
        />
      )}
    </div>
  )
}

function TileBottomBadges({ file }: { file: TrayFile }) {
  const { sending, paused, finishing } = progressOf(file)
  return (
    <div className="pointer-events-none absolute bottom-2 left-2 flex gap-1">
      {sending && !finishing && (
        <span className={overlayChip}>{file.progress}%</span>
      )}
      {paused && (
        <span className={cn(overlayChip, 'text-muted-foreground')}>
          {file.uploaded > 0 ? `Paused · ${file.progress}%` : 'Paused'}
        </span>
      )}
      {file.status === 'held' && (
        <span className={cn(overlayChip, 'text-muted-foreground')}>
          Not uploaded yet
        </span>
      )}
      {file.result && <Badges file={file} />}
    </div>
  )
}

function TileProgressBar({
  file,
  paused,
}: {
  file: TrayFile
  paused: boolean
}) {
  return (
    <>
      <span
        aria-hidden="true"
        className="absolute inset-x-0 bottom-0 h-1 bg-background/60"
      />
      <span
        aria-hidden="true"
        className={cn(
          'absolute bottom-0 left-0 h-1 transition-[width] duration-300 ease-out motion-reduce:transition-none',
          paused ? 'bg-muted-foreground/60' : 'bg-primary'
        )}
        style={{ width: `${file.progress}%` }}
      />
      <progress
        aria-label={`Upload progress for ${file.name}`}
        value={file.progress}
        max={100}
        className="sr-only"
      />
    </>
  )
}

/** The file's name: once it's in, a link to it (its sheet, where allowed). */
export function TileName({ file }: { file: TrayFile }) {
  const { name, result } = file
  const { user } = usePermissions()
  const sheetId = allows(user, 'viewFiles') ? result?.id : undefined
  return result ? (
    <a
      href={result.link}
      target="_blank"
      rel="noopener noreferrer"
      title={name}
      onClick={(event) => {
        if (
          !sheetId ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        )
          return
        event.preventDefault()
        openFileSheet(sheetId)
      }}
      className="block min-w-0 rounded-sm text-sm font-semibold underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
    >
      <UploadFilename name={name} />
    </a>
  ) : (
    <p className="truncate text-sm font-semibold" title={name}>
      <UploadFilename name={name} />
    </p>
  )
}

/** What happened to the file: why it failed, its link, or how it's going. */
function TileStatus({
  file,
  format,
  copied,
  onCopy,
  onRetry,
}: {
  file: TrayFile
  format: LinkFormat
  copied: boolean
  onCopy: (format: LinkFormat) => void
  onRetry: () => void
}) {
  if (file.status === 'failed')
    return <TileFailure file={file} onRetry={onRetry} />
  if (file.result)
    return (
      <TileLink
        name={file.name}
        link={file.result.link}
        format={format}
        copied={copied}
        onCopy={onCopy}
      />
    )
  return (
    <p className="mt-0.5 truncate text-xs tabular-nums text-muted-foreground">
      {progressLine(file)}
    </p>
  )
}

function TileFailure({
  file,
  onRetry,
}: {
  file: TrayFile
  onRetry: () => void
}) {
  return (
    <div className="mt-1 flex flex-col items-start gap-1.5">
      <p
        className="flex min-w-0 max-w-full items-start gap-1 text-xs leading-snug text-destructive"
        title={file.reason}
      >
        <AlertCircle
          className="mt-px h-3.5 w-3.5 shrink-0"
          aria-hidden="true"
        />
        <Reason text={file.reason ?? ''} />
      </p>
      {/* Not for a refusal of its type or size: sending it again
          would only be refused again. */}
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
    </div>
  )
}

function TileLink({
  name,
  link,
  format,
  copied,
  onCopy,
}: {
  name: string
  link: string
  format: LinkFormat
  copied: boolean
  onCopy: (format: LinkFormat) => void
}) {
  return (
    <div className="mt-0.5 flex min-w-0 items-center gap-1">
      <p
        className="flex min-w-0 flex-1 text-xs text-muted-foreground"
        title={link}
      >
        <EndFirst text={endingOf(link)} />
      </p>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="-my-1 -mr-1 h-7 w-7 shrink-0"
        aria-label={`Copy ${LINK_FORMAT_NAMES[format].toLowerCase()} for ${name}`}
        title={copied ? 'Copied' : 'Copy'}
        onClick={() => onCopy(format)}
      >
        {copied ? (
          <Check className="h-4 w-4 text-success" aria-hidden="true" />
        ) : (
          <Copy className="h-4 w-4" aria-hidden="true" />
        )}
      </Button>
    </div>
  )
}

/**
 * Why a file failed: the cause in red, any technical detail after its colon
 * quieter, so the file's name still leads its card.
 */
function Reason({ text }: { text: string }) {
  const colon = text.indexOf(': ')
  if (colon < 1) return <span className="min-w-0 break-words">{text}</span>
  return (
    <span className="min-w-0 break-words">
      {text.slice(0, colon + 1)}{' '}
      {/* Cut to two lines only where a pointer can show the tooltip. */}
      <span className="text-muted-foreground [@media(pointer:fine)]:line-clamp-2">
        {text.slice(colon + 2)}
      </span>
    </span>
  )
}

export function TrayFileMenu({
  file,
  format,
  onCopy,
  onDelete,
  onMakePrivate,
  compact = false,
}: {
  file: TrayFile
  format: LinkFormat
  onCopy: (format: LinkFormat) => void
  onDelete?: () => void
  onMakePrivate?: () => void
  compact?: boolean
}) {
  const link = file.result!.link
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        {compact ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 shrink-0"
            aria-label={`More for ${file.name}`}
          >
            <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
          </Button>
        ) : (
          <OverlayButton
            icon={MoreHorizontal}
            aria-label={`More for ${file.name}`}
          />
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {/* What it was uploaded as, readable on touch too. */}
        {file.outcome && (
          <>
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
              {describe(file.outcome)}
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem asChild>
          <a href={link} target="_blank" rel="noopener noreferrer">
            <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
            Open
          </a>
        </DropdownMenuItem>
        {LINK_FORMATS.filter((choice) => choice !== format).map((choice) => (
          <DropdownMenuItem key={choice} onSelect={() => onCopy(choice)}>
            <Copy className="h-4 w-4" aria-hidden="true" />
            Copy {LINK_FORMAT_NAMES[choice].toLowerCase()}
          </DropdownMenuItem>
        ))}
        {onMakePrivate && (
          <DropdownMenuItem onSelect={onMakePrivate}>
            <EyeOff className="h-4 w-4" aria-hidden="true" />
            Make private
          </DropdownMenuItem>
        )}
        {onDelete && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={onDelete}
              className="text-destructive focus:text-destructive"
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              Delete…
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** What the file was uploaded as, when that's more than public for good. */
function Badges({ file }: { file: TrayFile }) {
  const outcome = file.outcome
  if (!outcome) return null
  const badges = [
    outcome.visibility === 'PRIVATE' && { icon: Lock, label: 'Private' },
    outcome.password && { icon: KeyRound, label: 'Password' },
    outcome.expires && { icon: Clock, label: outcome.expires },
  ].filter((badge) => !!badge)
  return badges.map(({ icon: Icon, label }) => (
    <span
      key={label}
      title={label}
      className={cn(overlayChip, 'pointer-events-auto')}
    >
      <Icon className="h-3 w-3" aria-hidden="true" />
      <span className="sr-only">{label}</span>
    </span>
  ))
}

/** "Public · never expires", "Private · deleted after 1 day · password". */
function describe(outcome: NonNullable<TrayFile['outcome']>) {
  return [
    outcome.visibility === 'PUBLIC' ? 'Public' : 'Private',
    outcome.expires ?? 'Never expires',
    ...(outcome.password ? ['Password'] : []),
    ...(outcome.folder ? [outcome.folder.name] : []),
  ].join(' · ')
}
