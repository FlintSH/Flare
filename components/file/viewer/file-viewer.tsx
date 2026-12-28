import { Suspense, lazy } from 'react'

import type { FileKindInfo } from '@/lib/files/file-kind'
import {
  type FileUrls,
  VIDEO_POSTER_SIZE,
  thumbnailLoader,
} from '@/lib/files/urls'

// Each viewer is a chunk of its own, so a sheet downloads the code for the
// kind of file it shows and no other.
const AudioViewer = lazy(async () => ({
  default: (await import('./viewers/audio-viewer')).AudioViewer,
}))
const CsvViewer = lazy(async () => ({
  default: (await import('./viewers/csv-viewer')).CsvViewer,
}))
const PdfViewer = lazy(async () => ({
  default: (await import('./viewers/pdf-viewer')).PdfViewer,
}))
const TextContent = lazy(async () => ({
  default: (await import('./components/text-content')).TextContent,
}))
const VideoViewer = lazy(async () => ({
  default: (await import('./viewers/video-viewer')).VideoViewer,
}))

type ViewerProps = FileKindInfo & {
  name: string
  bytes: number
  urls: FileUrls
}

/** A PDF, a recording or text in its owner's file sheet; no view is counted. */
export function FileViewer(props: ViewerProps) {
  return (
    <div className="flex min-w-0 items-center justify-center">
      <Suspense fallback={null}>
        <Viewer {...props} />
      </Suspense>
    </div>
  )
}

function Viewer(file: ViewerProps) {
  const { name, bytes, urls } = file
  const { content, thumbnail } = urls
  switch (file.kind) {
    case 'pdf':
      return <PdfViewer name={name} src={content} />
    case 'video':
      return (
        <VideoViewer
          name={name}
          src={content}
          poster={thumbnailLoader({ src: thumbnail, width: VIDEO_POSTER_SIZE })}
        />
      )
    case 'audio':
      return <AudioViewer name={name} src={content} />
    case 'csv':
      return (
        <CsvViewer url={content} bytes={bytes} delimiter={file.delimiter} />
      )
    case 'code':
    case 'text':
      return (
        <TextContent
          name={name}
          url={content}
          language={file.language}
          bytes={bytes}
        />
      )
    default:
      return null
  }
}
