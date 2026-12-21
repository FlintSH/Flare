import {
  type ReactNode,
  Suspense,
  lazy,
  useEffect,
  useEffectEvent,
} from 'react'

import { type Root, createRoot } from 'react-dom/client'

import { LoadingState } from '@/components/file/viewer/components/loading-state'
import type { FileViewerFile } from '@/components/file/viewer/types'
import { ThemeProvider } from '@/components/theme/theme-provider'
import { Toaster } from '@/components/ui/toaster'

import { fileUrls } from '@/lib/files/urls'

import { useOcr } from '@/hooks/use-ocr'

export interface ShareIslandProps {
  file: FileViewerFile
  verifiedPassword?: string
}

const ArchiveViewer = lazy(() =>
  import('@/components/file/viewer/viewers/archive-viewer').then((m) => ({
    default: m.ArchiveViewer,
  }))
)

const CsvViewer = lazy(() =>
  import('@/components/file/viewer/viewers/csv-viewer').then((m) => ({
    default: m.CsvViewer,
  }))
)

const TextContent = lazy(() =>
  import('@/components/file/viewer/components/text-content').then((m) => ({
    default: m.TextContent,
  }))
)

const OcrDialog = lazy(() =>
  import('@/components/shared/ocr-dialog').then((m) => ({
    default: m.OcrDialog,
  }))
)

function resolvedDocumentTheme(): 'dark' | 'light' {
  return typeof document !== 'undefined' &&
    document.documentElement.classList.contains('dark')
    ? 'dark'
    : 'light'
}

/**
 * Share pages show the instance's theme to every visitor. next-themes reads
 * its saved mode first, and under its default key that is a signed-in
 * visitor's dashboard theme, so the island keeps a key of its own, which
 * nothing writes, and starts from the mode the page already shows.
 */
function IslandTheme({ children }: { children: ReactNode }) {
  return (
    <ThemeProvider
      attribute="class"
      defaultTheme={resolvedDocumentTheme()}
      storageKey="flare-share-theme"
      enableSystem
      disableTransitionOnChange
    >
      {children}
    </ThemeProvider>
  )
}

function ShareViewerIsland({ file, verifiedPassword }: ShareIslandProps) {
  const urls = fileUrls(file, { password: verifiedPassword })

  let viewer = null
  switch (file.kind) {
    case 'archive':
      viewer = (
        <ArchiveViewer
          file={file}
          format={file.archiveFormat}
          password={verifiedPassword}
        />
      )
      break
    case 'csv':
      viewer = (
        <CsvViewer
          url={urls.content}
          bytes={file.size}
          delimiter={file.delimiter}
        />
      )
      break
    case 'code':
    case 'text':
      viewer = (
        <TextContent
          name={file.name}
          url={urls.content}
          language={file.language}
          bytes={file.size}
        />
      )
      break
    default:
      return null
  }

  return (
    <IslandTheme>
      <Suspense fallback={<LoadingState />}>{viewer}</Suspense>
      <Toaster />
    </IslandTheme>
  )
}

function OcrIsland({
  url,
  filename,
  requestId,
}: {
  url: string
  filename?: string
  requestId: number
}) {
  const ocr = useOcr(url)
  const triggerExtract = useEffectEvent(() => {
    void ocr.extract()
  })

  useEffect(() => {
    triggerExtract()
  }, [requestId])

  return (
    <IslandTheme>
      <Suspense fallback={null}>
        <OcrDialog {...ocr.dialog} filename={filename} />
      </Suspense>
      <Toaster />
    </IslandTheme>
  )
}

let ocrRoot: Root | null = null
let ocrRequestCounter = 0

/**
 * Lazily mount and trigger the OCR extraction dialog on a Zero-JS image share
 * page when the visitor clicks "Extract text".
 */
export function openOcrDialog({
  url,
  filename,
}: {
  url: string
  filename?: string
}): void {
  if (typeof document === 'undefined') return
  let host = document.getElementById('flare-ocr-island')
  if (!host) {
    host = document.createElement('div')
    host.id = 'flare-ocr-island'
    document.body.appendChild(host)
  }
  if (!ocrRoot) {
    ocrRoot = createRoot(host)
  }
  ocrRequestCounter += 1
  ocrRoot.render(
    <OcrIsland url={url} filename={filename} requestId={ocrRequestCounter} />
  )
}

function mountShareIsland(): void {
  if (typeof document === 'undefined') return
  const mount = document.getElementById('flare-share-island')
  if (!mount) return
  const rawProps = mount.dataset.props
  if (!rawProps) return
  try {
    const props = JSON.parse(rawProps) as ShareIslandProps
    createRoot(mount).render(<ShareViewerIsland {...props} />)
  } catch {
    // Malformed island payload; leave server-rendered fallback untouched.
  }
}

mountShareIsland()
