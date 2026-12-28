import { type MouseEvent, useState } from 'react'

import { FileType } from '@/types/components/file'
import { format, formatDistanceToNow } from 'date-fns'
import {
  Clock,
  Download,
  Eye,
  Folder,
  Globe,
  KeyRound,
  Lock,
  MoreHorizontal,
  Tag,
  Timer,
} from 'lucide-react'

import { FileActionMenuItems } from '@/components/file/actions/file-action-menu'
import { useFileActions } from '@/components/file/actions/use-file-actions'
import { FileTypeIcon } from '@/components/file/file-type-icon'
import { FileSheet } from '@/components/file/sheet/file-sheet-code'
import { VideoBadge } from '@/components/file/video-badge'
import Image from '@/components/shared/image'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

import { openFileSheet } from '@/lib/client/file-sheet'
import { fileKind, fileTypeLabel, hasThumbnail } from '@/lib/files/file-kind'
import type { FolderView } from '@/lib/folders/constants'
import Link from '@/lib/router/link'
import { cn, formatFileSize, getRelativeTime } from '@/lib/utils'

// Folder and tag labels share one fixed-height line with the activity counts,
// so every card in the grid keeps the same height. Each name is capped so a
// long label cannot crowd out a short one in narrow cards, and counts from
// 1,000 are abbreviated (1.4K) so large numbers leave room for the labels.
const labelClassName =
  'inline-flex h-5 min-w-0 items-center gap-1 overflow-hidden rounded-md border border-border/60 bg-muted/70 px-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none [@media(pointer:coarse)]:h-6'
const compactCount = new Intl.NumberFormat('en-US', { notation: 'compact' })

const graphemes = new Intl.Segmenter()

// Only the first part shrinks. Keep revision numbers and extensions together
// and split on graphemes.
function CardName({ name }: { name: string }) {
  const parts = Array.from(graphemes.segment(name), (part) => part.segment)
  // Prefer a complete trailing word like "v12.txt" when one fits.
  const end = parts.slice(-Math.min(11, Math.ceil(parts.length / 2)))
  const boundary = end.findIndex(
    (part, i) => i <= end.length - 7 && part === ' '
  )
  // Keep the separator on the shrinking side so it disappears with the
  // omitted text and survives intact when the whole name fits.
  let split = parts.length - end.length + (boundary < 0 ? 0 : boundary + 1)
  while (parts[split] === ' ') split++
  return (
    <>
      <span className="overflow-hidden text-ellipsis whitespace-pre">
        {parts.slice(0, split).join('')}
      </span>
      <span className="flex max-w-[70%] shrink-0 justify-end overflow-hidden">
        {parts.slice(split).join('')}
      </span>
    </>
  )
}

interface FileCardProps {
  file: FileType
  onDelete?: (id: string) => void
  onBrowseArchive?: () => void
  onEditTags?: () => void
  onTagSelect?: (id: string) => void
  folder?: FolderView
  onFolderSelect?: (id: string) => void
  selected?: boolean
  onSelect?: () => void
}

/**
 * One file in the library. It shows the file it is given; each action ends
 * by asking the library to reload, which brings the changed file.
 */
export function FileCard({
  file,
  onDelete,
  onBrowseArchive,
  onEditTags,
  onTagSelect,
  folder,
  onFolderSelect,
  selected,
  onSelect,
}: FileCardProps) {
  // A file opens its sheet in the app; a modified click still opens its
  // share page in a new tab, as a link does.
  const openSheet = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    openFileSheet(file.id)
  }
  const {
    urls,
    editTags,
    offered,
    permitted,
    menuLabel,
    preloadDialogs,
    dialogs: fileDialogs,
  } = useFileActions(file, {
    onDelete,
    onBrowseArchive,
    onEditTags,
  })
  // The sheet a click opens, and the dialogs its menu opens, come ahead of it.
  const preload = () => {
    FileSheet.preload()
    preloadDialogs()
  }
  return (
    <Card
      onPointerEnter={preload}
      onFocus={preload}
      className={cn(
        'group relative min-w-0 overflow-hidden rounded-xl border-border/60 bg-panel shadow-sm transition-colors',
        // Selected cards keep a 2px edge inside the column: the border plus a
        // ring drawn above the thumbnail and the hover veil, so it looks the
        // same on every card and while hovered. The ring sits inside the
        // border, so its corners use the border's inner radius.
        selected
          ? 'border-primary after:pointer-events-none after:absolute after:inset-0 after:z-20 after:rounded-[calc(0.75rem-1px)] after:ring-1 after:ring-inset after:ring-primary'
          : 'hover:border-primary/30'
      )}
    >
      <div className="relative">
        {onSelect ? (
          <label className="relative block aspect-[4/3] cursor-pointer overflow-hidden bg-muted/50 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-ring">
            <CardPreview file={file} thumbnail={urls.thumbnail} />
            <span className="absolute left-2 top-2 z-10 flex items-center rounded-lg border border-border/50 bg-background/95 p-2 shadow-sm">
              <input
                type="checkbox"
                checked={!!selected}
                onChange={onSelect}
                aria-label={`Select ${file.name}`}
                className="h-4 w-4 cursor-pointer accent-primary"
              />
            </span>
          </label>
        ) : (
          <Link
            href={urls.page}
            aria-label={`Open ${file.name}`}
            aria-haspopup="dialog"
            data-sheet-opener={file.id}
            onClick={openSheet}
            className="relative block aspect-[4/3] overflow-hidden bg-muted/50 after:pointer-events-none after:absolute after:inset-0 after:z-10 after:hidden after:ring-2 after:ring-inset after:ring-ring focus-visible:outline-none focus-visible:after:block"
          >
            <CardPreview file={file} thumbnail={urls.thumbnail} />
          </Link>
        )}
        <div className="absolute right-2 top-2">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 rounded-lg border border-border/50 bg-background/90 shadow-sm hover:bg-background focus-visible:shadow-focus-gap data-[state=open]:bg-accent"
                aria-label={`Manage ${file.name}`}
                title="Manage file"
              >
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <FileActionMenuItems offered={offered} label={menuLabel} />
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <CardStatus file={file} />
        {file.expiresAt && !onSelect && permitted('expiration') && (
          <ExpiryButton fileId={file.id} expiresAt={file.expiresAt} />
        )}
      </div>
      <div className="border-t border-border/40 p-2.5 sm:p-3">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-0.5 sm:flex-nowrap">
          <Link
            href={urls.page}
            title={file.name}
            data-sheet-opener={onSelect ? file.id : undefined}
            aria-label={file.name}
            aria-haspopup="dialog"
            onClick={openSheet}
            className="flex min-w-0 max-w-full basis-full whitespace-pre rounded-sm text-sm font-semibold sm:basis-auto hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:-my-0.5 [@media(pointer:coarse)]:py-0.5"
          >
            <CardName name={file.name} />
          </Link>
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {formatFileSize(file.size)}
          </span>
        </div>
        <div className="mt-1 flex h-5 items-center gap-3 text-xs text-muted-foreground">
          <CardLabels
            tags={file.tags ?? []}
            folder={folder}
            onFolderSelect={onFolderSelect}
            onTagSelect={onTagSelect}
            onEditTags={editTags?.run}
          />
          <CardCounts views={file.views} downloads={file.downloads} />
        </div>
      </div>

      {fileDialogs}
    </Card>
  )
}

function CardPreview({
  file,
  thumbnail,
}: {
  file: FileType
  thumbnail: string
}) {
  const [previewFailed, setPreviewFailed] = useState(false)
  if (hasThumbnail(file) && !previewFailed)
    return (
      <>
        <Image
          key={thumbnail}
          resized
          src={thumbnail}
          alt={file.name}
          fill
          className="object-cover opacity-0 data-[loaded=true]:opacity-100"
          // The card's drawn width and a fifth more: a 16:9 picture cropped
          // to 4:3 needs more pixels than the card is wide.
          sizes="(min-width: 1288px) 358px, (min-width: 1056px) calc(30vw - 29px), (min-width: 800px) calc(40vw - 31px), calc(60vw - 31px)"
          // Hide native alt text and the broken-image glyph until the image loads.
          onLoad={(event) => {
            event.currentTarget.dataset.loaded = 'true'
          }}
          onError={() => setPreviewFailed(true)}
        />
        {/* Steps aside for the hover and focus controls, as the
            icon of a file without a picture does. */}
        {fileKind(file).kind === 'video' && <VideoBadge />}
      </>
    )
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3">
      <FileTypeIcon file={file} className="h-12 w-12 text-muted-foreground" />
      <span className="rounded-md border border-border bg-background/60 px-2 py-1 text-xs font-medium text-muted-foreground max-sm:hidden">
        {file.name.includes('.')
          ? file.name.split('.').pop()?.toUpperCase().slice(0, 12)
          : fileTypeLabel(file.mimeType)}
      </span>
    </div>
  )
}

/** Who can open the file, and when it was uploaded, over its picture. */
function CardStatus({ file }: { file: FileType }) {
  const visibilityLabel = file.visibility === 'PUBLIC' ? 'Public' : 'Private'
  const VisibilityIcon = file.visibility === 'PUBLIC' ? Globe : Lock
  return (
    <div className="pointer-events-none absolute bottom-2 inset-x-2 flex items-end justify-between gap-2 text-xs">
      <span className="inline-flex items-center gap-1 rounded-md border border-border/40 bg-background/90 px-2 py-1 backdrop-blur-sm">
        {file.hasPassword ? (
          <KeyRound className="h-3 w-3" />
        ) : (
          <VisibilityIcon className="h-3 w-3" />
        )}
        {file.hasPassword ? 'Protected' : visibilityLabel}
      </span>
      <span
        className="hidden items-center gap-1 rounded-md border border-border/40 bg-background/90 px-2 py-1 backdrop-blur-sm sm:inline-flex"
        title={format(new Date(file.uploadedAt), 'PPP p')}
      >
        <Clock className="h-3 w-3" />
        {getRelativeTime(new Date(file.uploadedAt))}
      </span>
    </div>
  )
}

function ExpiryButton({
  fileId,
  expiresAt,
}: {
  fileId: string
  expiresAt: string
}) {
  return (
    <button
      type="button"
      onClick={() => openFileSheet(fileId)}
      title={`Expiration scheduled for ${format(new Date(expiresAt), 'PPP p')}`}
      className="absolute left-2 top-2 inline-flex h-8 max-w-[calc(100%-3.5rem)] items-center gap-1 rounded-md border border-border/50 bg-background/90 px-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Timer className="h-3 w-3 shrink-0 text-primary" />
      <span className="truncate">
        {formatDistanceToNow(new Date(expiresAt), {
          addSuffix: true,
        })}
      </span>
    </button>
  )
}

/** The file's folder and first tags, each a shortcut to the files it holds. */
function CardLabels({
  tags,
  folder,
  onFolderSelect,
  onTagSelect,
  onEditTags,
}: {
  tags: NonNullable<FileType['tags']>
  folder?: FolderView
  onFolderSelect?: (id: string) => void
  onTagSelect?: (id: string) => void
  onEditTags?: () => void
}) {
  const visibleTags = tags.slice(0, folder ? 1 : 2)
  const hidden = tags.length - visibleTags.length
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      {folder && (
        <button
          type="button"
          onClick={() => onFolderSelect?.(folder.id)}
          disabled={!onFolderSelect}
          title={folder.name}
          aria-label={`Open folder ${folder.name}`}
          className={labelClassName}
        >
          <Folder className="h-2.5 w-2.5 shrink-0" />
          <span className="max-w-20 truncate">{folder.name}</span>
        </button>
      )}
      {visibleTags.map((tag) => (
        <button
          key={tag.id}
          type="button"
          onClick={() => onTagSelect?.(tag.id)}
          disabled={!onTagSelect}
          title={tag.name}
          aria-label={`Show files tagged ${tag.name}`}
          className={labelClassName}
        >
          <Tag className="h-2.5 w-2.5 shrink-0" />
          <span className="max-w-20 truncate">{tag.name}</span>
        </button>
      ))}
      {hidden > 0 &&
        (onEditTags ? (
          <button
            type="button"
            onClick={onEditTags}
            aria-label={`View all ${tags.length} tags`}
            className="shrink-0 rounded px-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:h-6 [@media(pointer:coarse)]:min-w-6"
          >
            +{hidden}
          </button>
        ) : (
          <span
            title={`${tags.length} tags`}
            className="shrink-0 px-1 text-xs text-muted-foreground"
          >
            +{hidden}
          </span>
        ))}
    </div>
  )
}

function CardCounts({
  views,
  downloads,
}: {
  views: number
  downloads: number
}) {
  return (
    <div className="ml-auto hidden shrink-0 items-center gap-3 tabular-nums sm:flex">
      <span
        className="inline-flex items-center gap-1"
        aria-label={`${views} views`}
        title={`${views.toLocaleString('en-US')} views`}
      >
        <Eye className="h-3 w-3" />
        {compactCount.format(views)}
      </span>
      <span
        className="inline-flex items-center gap-1"
        aria-label={`${downloads} downloads`}
        title={`${downloads.toLocaleString('en-US')} downloads`}
      >
        <Download className="h-3 w-3" />
        {compactCount.format(downloads)}
      </span>
    </div>
  )
}
