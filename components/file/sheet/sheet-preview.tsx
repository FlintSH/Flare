import { useState } from 'react'

import { FileType } from '@/types/components/file'
import { ScanText } from 'lucide-react'

import { FileTypeIcon } from '@/components/file/file-type-icon'
import { FileViewer } from '@/components/file/viewer/file-viewer'
import { Button } from '@/components/ui/button'
import { LinkFormatMenu, useLinkFormat } from '@/components/upload/link-format'

import { viewImage } from '@/lib/client/file-sheet'
import { fileKind } from '@/lib/files/file-kind'
import { thumbnailLoader } from '@/lib/files/urls'
import { formatLink } from '@/lib/uploads/link-formats'

import { CopyBar } from './copy-bar'
import type { SheetFileProps } from './file-sheet'

/** The file itself, as large as the sheet allows, or its icon. */
export function SheetPreview({ file, actions }: SheetFileProps) {
  // A still picture is shown at the sheet's size, not downloaded whole for
  // each step; an animation or a drawing is shown as it is. The original
  // when the smaller copy can't be made.
  const sized = /^image\/(jpeg|png|webp|avif|heic|heif|tiff|bmp)$/.test(
    file.mimeType
  )
  const [sizedFailed, setSizedFailed] = useState<string | null>(null)
  const kind = fileKind(file)
  const { urls } = actions
  const browse = actions.offered('browseArchive')
  const ocr = actions.offered('ocr')
  return (
    <div className="max-h-[27dvh] min-h-24 shrink-0 overflow-auto border-y border-border/60 bg-muted/20 sm:max-h-[42dvh]">
      {kind.kind === 'archive' ||
      kind.kind === 'other' ||
      kind.kind === 'unsupported-archive' ? (
        <div className="flex flex-col items-center gap-3 p-8">
          <FileTypeIcon
            file={file}
            className="h-10 w-10 text-muted-foreground"
          />
          {kind.kind === 'archive' && browse && (
            <Button variant="outline" size="sm" onClick={browse.run}>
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
          {ocr && (
            // What you can do with the picture, on it.
            <Button
              variant="secondary"
              size="sm"
              className="absolute bottom-2 right-2 h-8 shadow-sm focus-visible:shadow-focus-gap"
              disabled={ocr.disabled}
              onClick={ocr.run}
            >
              <ScanText className="h-4 w-4" />
              {ocr.disabled ? 'Extracting text…' : 'Extract text'}
            </Button>
          )}
        </div>
      ) : (
        <FileViewer
          {...kind}
          name={file.name}
          bytes={Math.round(file.size * 1024 * 1024)}
          urls={urls}
        />
      )}
    </div>
  )
}

/** The file's link, to copy in the format chosen. */
export function LinkBar({ file, link }: { file: FileType; link: string }) {
  const [format, setFormat] = useLinkFormat()
  return (
    <CopyBar
      link={link}
      text={formatLink(format, { link, name: file.name, type: file.mimeType })}
    >
      <LinkFormatMenu format={format} onChange={setFormat} />
    </CopyBar>
  )
}
