import { useState } from 'react'

import { FileType } from '@/types/components/file'
import { ScanText } from 'lucide-react'

import { isArchiveCandidate } from '@/components/archives/archive-utils'
import { FileTypeIcon } from '@/components/file/file-type-icon'
import { FileViewer } from '@/components/file/viewer/file-viewer'
import { Button } from '@/components/ui/button'
import { LinkFormatMenu, useLinkFormat } from '@/components/upload/link-format'

import { viewImage } from '@/lib/client/file-sheet'
import { fileKind } from '@/lib/files/file-kind'
import { fileUrls, thumbnailLoader } from '@/lib/files/urls'
import { formatLink } from '@/lib/uploads/link-formats'

import { CopyBar } from './copy-bar'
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
    <div className="max-h-[27dvh] min-h-24 shrink-0 overflow-auto border-y border-border/60 bg-muted/20 sm:max-h-[42dvh]">
      {kind.kind === 'archive' ||
      kind.kind === 'other' ||
      kind.kind === 'unsupported-archive' ? (
        <div className="flex flex-col items-center gap-3 p-8">
          <FileTypeIcon
            file={file}
            className="h-10 w-10 text-muted-foreground"
          />
          {isArchiveCandidate(file.name, file.mimeType) && canBrowseArchive && (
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
              className="absolute bottom-2 right-2 h-8 shadow-sm"
              disabled={actions.ocrBusy}
              onClick={actions.offered('ocr')?.run}
            >
              <ScanText className="h-4 w-4" />
              {actions.ocrBusy ? 'Extracting text…' : 'Extract text'}
            </Button>
          )}
        </div>
      ) : (
        <FileViewer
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
