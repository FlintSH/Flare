'use client'

import { useEffect, useRef, useState } from 'react'

import { FileType } from '@/types/components/file'
import { Check, Copy, ScanText } from 'lucide-react'

import { isArchiveCandidate } from '@/components/archives/archive-utils'
import { FileTypeIcon } from '@/components/file/file-type-icon'
import { FileViewer } from '@/components/file/viewer/file-viewer'
import { Button } from '@/components/ui/button'
import { LinkFormatMenu, useLinkFormat } from '@/components/upload/link-format'

import { copyText } from '@/lib/client/clipboard'
import { viewImage } from '@/lib/client/file-sheet'
import { fileKind } from '@/lib/files/file-kind'
import { fileUrls, thumbnailLoader } from '@/lib/files/urls'
import { formatLink } from '@/lib/uploads/link-formats'

import { useToast } from '@/hooks/use-toast'

import type { FileActions } from './file-sheet'

/** The file itself, as large as the sheet allows, or its icon. */
export function SheetPreview({
  file,
  actions,
  canBrowseArchive,
  onBrowse,
}: {
  file: FileType
  actions: FileActions
  canBrowseArchive: boolean
  onBrowse: () => void
}) {
  // A still picture is shown at the sheet's size, not downloaded whole for
  // each step; an animation or a drawing is shown as it is. The original
  // when the smaller copy can't be made.
  const sized = /^image\/(jpeg|png|webp|avif|heic|heif|tiff|bmp)$/.test(
    file.mimeType
  )
  const [sizedFailed, setSizedFailed] = useState<string | null>(null)
  const kind = fileKind(file)
  const urls = fileUrls(file)
  return (
    <div className="relative shrink-0">
      <div className="max-h-[27dvh] min-h-24 shrink-0 overflow-auto border-y border-border/60 bg-muted/20 sm:max-h-[42dvh]">
        {kind.kind === 'archive' ||
        kind.kind === 'other' ||
        kind.kind === 'unsupported-archive' ? (
          <div className="flex flex-col items-center gap-3 p-8">
            <FileTypeIcon
              file={file}
              className="h-10 w-10 text-muted-foreground"
            />
            {isArchiveCandidate(file.name, file.mimeType) &&
              canBrowseArchive && (
                <Button variant="outline" size="sm" onClick={onBrowse}>
                  Browse archive
                </Button>
              )}
          </div>
        ) : kind.kind === 'image' ? (
          // The whole picture, fitted, rather than the share page's frame.
          // The content route, which counts no view: looking at your own
          // file isn't a visit. Its one action sits on its corner.
          <div className="relative mx-auto w-fit max-w-full">
            <a
              href={urls.content}
              target="_blank"
              rel="noopener noreferrer"
              title="View full size"
              // In the library, its viewer, which steps through the images.
              onClick={(event) => {
                if (
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey
                )
                  return
                if (viewImage(file)) event.preventDefault()
              }}
            >
              <img
                src={
                  sized && sizedFailed !== file.id
                    ? thumbnailLoader({ src: urls.thumbnail, width: 960 })
                    : urls.content
                }
                onError={() => {
                  if (sized) setSizedFailed(file.id)
                }}
                alt={file.name}
                className="mx-auto max-h-[27dvh] w-auto max-w-full object-contain sm:max-h-[42dvh]"
              />
            </a>
            {actions.offered('ocr') && (
              // What you can do with the picture, on it.
              <Button
                variant="secondary"
                size="sm"
                className="absolute bottom-2 right-2 h-8 shadow-sm focus-visible:shadow-focus-gap"
                disabled={actions.ocrBusy}
                onClick={actions.offered('ocr')?.run}
              >
                <ScanText className="h-4 w-4" aria-hidden="true" />
                {actions.ocrBusy ? 'Extracting text…' : 'Extract text'}
              </Button>
            )}
          </div>
        ) : (
          <FileViewer
            ownView
            file={{
              id: file.id,
              name: file.name,
              urlPath: file.urlPath,
              mimeType: file.mimeType,
              visibility: file.visibility,
              size: Math.round(file.size * 1024 * 1024),
              ...kind,
            }}
          />
        )}
      </div>
    </div>
  )
}

/** The file's link, to copy in the format chosen. */
export function LinkBar({ file, link }: { file: FileType; link: string }) {
  const { toast } = useToast()
  const [format, setFormat] = useLinkFormat()
  const [copied, setCopied] = useState(false)
  const copiedTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(copiedTimer.current), [])
  const copyLink = async () => {
    const text = formatLink(format, {
      link,
      name: file.name,
      type: file.mimeType,
    })
    if (await copyText(text)) {
      setCopied(true)
      // Each copy shows Copied for its own two seconds.
      clearTimeout(copiedTimer.current)
      copiedTimer.current = setTimeout(() => setCopied(false), 2000)
      toast({ title: 'Link copied' })
    } else
      toast({
        title: 'Couldn’t copy the link',
        description: 'Select the link and copy it manually.',
        variant: 'destructive',
      })
  }
  return (
    <div className="flex items-center gap-2 px-5 py-4">
      <code
        className="min-w-0 flex-1 truncate rounded-lg border border-border/60 bg-background/60 px-3 py-2 font-mono text-xs text-muted-foreground"
        title={link}
      >
        {/* On a phone the path, which tells files apart, gets the room. */}
        <span className="max-sm:hidden">
          {link.replace(/^https?:\/\//, '').split('/')[0]}
        </span>
        {link.replace(/^https?:\/\/[^/]+/, '')}
      </code>
      <Button size="sm" className="h-9" onClick={() => void copyLink()}>
        {copied ? (
          <Check className="h-4 w-4" aria-hidden="true" />
        ) : (
          <Copy className="h-4 w-4" aria-hidden="true" />
        )}
        {copied ? 'Copied' : 'Copy'}
      </Button>
      <LinkFormatMenu
        format={format}
        onChange={(next) => {
          setFormat(next)
          setCopied(false)
        }}
      />
    </div>
  )
}
