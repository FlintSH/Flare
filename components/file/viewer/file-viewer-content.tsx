'use client'

import { Suspense, lazy } from 'react'

import { VIDEO_POSTER_SIZE, fileUrls, thumbnailLoader } from '@/lib/files/urls'

import { UnsupportedState } from './components/unsupported-state'
import type { FileViewerFile } from './types'

// Each viewer is a chunk of its own, so a share page downloads the code for
// the kind of file it shows and no other: an image brings no code editor, a
// text file no media player.
const ArchiveViewer = lazy(() =>
  import('./viewers/archive-viewer').then((module) => ({
    default: module.ArchiveViewer,
  }))
)
const AudioViewer = lazy(() =>
  import('./viewers/audio-viewer').then((module) => ({
    default: module.AudioViewer,
  }))
)
const CsvViewer = lazy(() =>
  import('./viewers/csv-viewer').then((module) => ({
    default: module.CsvViewer,
  }))
)
const ImageViewer = lazy(() =>
  import('./viewers/image-viewer').then((module) => ({
    default: module.ImageViewer,
  }))
)
const PdfViewer = lazy(() =>
  import('./viewers/pdf-viewer').then((module) => ({
    default: module.PdfViewer,
  }))
)
const TextContent = lazy(() =>
  import('./components/text-content').then((module) => ({
    default: module.TextContent,
  }))
)
const VideoViewer = lazy(() =>
  import('./viewers/video-viewer').then((module) => ({
    default: module.VideoViewer,
  }))
)

export function FileViewerContent({
  file,
  password,
  hydrated,
  ownView,
}: {
  file: FileViewerFile
  password?: string
  hydrated: boolean
  /** The owner looking at their own file: nothing counts it as a view. */
  ownView?: boolean
}) {
  const urls = fileUrls(file, { password })
  const src = hydrated ? urls.content : undefined

  const renderViewer = () => {
    switch (file.kind) {
      case 'archive':
        return (
          <ArchiveViewer
            file={file}
            format={file.archiveFormat}
            password={password}
          />
        )
      case 'unsupported-archive':
        return (
          <UnsupportedState>
            Flare previews ZIP, TAR, TAR.GZ (TGZ) and GZIP. Download this one to
            open it on your device.
          </UnsupportedState>
        )
      case 'image':
        // Not held back like the others: the browser starts on the picture as
        // soon as it reads the page, and the viewer takes it from there.
        return <ImageViewer file={file} src={urls.content} />
      case 'pdf':
        return <PdfViewer name={file.name} src={src} />
      case 'video':
        return (
          <VideoViewer
            file={file}
            lookupUrl={urls.direct}
            src={ownView ? urls.content : undefined}
            poster={thumbnailLoader({
              src: urls.thumbnail,
              width: VIDEO_POSTER_SIZE,
            })}
          />
        )
      case 'audio':
        return <AudioViewer file={file} src={src} />
      case 'csv':
        return (
          <CsvViewer
            url={urls.content}
            bytes={file.size}
            delimiter={file.delimiter}
          />
        )
      case 'code':
      case 'text':
        return (
          <TextContent
            name={file.name}
            url={urls.content}
            language={file.language}
            bytes={file.size}
          />
        )
      default:
        return <UnsupportedState />
    }
  }

  return <Suspense fallback={null}>{renderViewer()}</Suspense>
}
