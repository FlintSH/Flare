import { Suspense, lazy } from 'react'

import { VIDEO_POSTER_SIZE, fileUrls, thumbnailLoader } from '@/lib/files/urls'

import type { FileViewerFile } from './types'

// Each viewer is a chunk of its own, so a sheet downloads the code for the
// kind of file it shows and no other.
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

/** A PDF, a recording or text in its owner's file sheet; no view is counted. */
export function FileViewer({ file }: { file: FileViewerFile }) {
  return (
    <div className="flex min-w-0 items-center justify-center">
      <Suspense fallback={null}>
        <Viewer file={file} />
      </Suspense>
    </div>
  )
}

function Viewer({ file }: { file: FileViewerFile }) {
  const { content, thumbnail } = fileUrls(file)
  switch (file.kind) {
    case 'pdf':
      return <PdfViewer name={file.name} src={content} />
    case 'video':
      return (
        <VideoViewer
          name={file.name}
          src={content}
          poster={thumbnailLoader({ src: thumbnail, width: VIDEO_POSTER_SIZE })}
        />
      )
    case 'audio':
      return <AudioViewer name={file.name} src={content} />
    case 'csv':
      return (
        <CsvViewer url={content} bytes={file.size} delimiter={file.delimiter} />
      )
    case 'code':
    case 'text':
      return (
        <TextContent
          name={file.name}
          url={content}
          language={file.language}
          bytes={file.size}
        />
      )
    default:
      return null
  }
}
