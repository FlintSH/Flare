import { useState } from 'react'

import { ExternalLink, FileText } from 'lucide-react'

import { Button } from '@/components/ui/button'

import { cn } from '@/lib/utils'

import { LoadingState } from '../components/loading-state'
import { PreviewPlaceholder } from '../components/preview-placeholder'

const stageHeightClassName = 'h-[var(--stage-max,70vh)] min-h-80'

/**
 * Whether this browser shows a PDF inside a page. Android browsers, and
 * desktop ones with the built-in viewer turned off, download it instead and
 * leave the frame blank. Browsers that don't say are assumed to show it.
 */
function showsPdfInline() {
  return (
    typeof navigator === 'undefined' || navigator.pdfViewerEnabled !== false
  )
}

/** `src` is set once the page is interactive, so this only runs in a browser. */
export function PdfViewer({ name, src }: { name: string; src?: string }) {
  const [loadedSrc, setLoadedSrc] = useState<string>()

  if (src && !showsPdfInline())
    return (
      <div className="w-full p-4 sm:p-5">
        <PreviewPlaceholder
          icon={FileText}
          title="This browser opens PDFs in their own tab"
          titleAs="h2"
          description="Open the document to read it, or download it to keep a copy."
          className="py-10"
        >
          {/* Outline, so Download stays the page's one filled button. */}
          <Button asChild size="sm" variant="outline" className="mt-2">
            <a href={src} target="_blank" rel="noopener noreferrer">
              <ExternalLink aria-hidden="true" />
              Open PDF
              <span className="sr-only"> in a new tab</span>
            </a>
          </Button>
        </PreviewPlaceholder>
      </div>
    )

  const loaded = !!src && loadedSrc === src

  return (
    // The frame has the stage's height from the start. The loading state
    // fills it until the browser's own viewer has loaded, then leaves the
    // page, so nothing keeps announcing a document that is already open.
    <div className={cn('relative w-full', stageHeightClassName)}>
      {!loaded && (
        <LoadingState
          message="Loading document…"
          className="absolute inset-0 h-full"
        />
      )}
      {src && (
        // Chromium otherwise opens a thumbnail sidebar that shrinks the page.
        // react-doctor-disable-next-line react-doctor/iframe-missing-sandbox -- browsers refuse to run their PDF viewer in a sandboxed frame; the frame only shows this file's own PDF
        <iframe
          src={`${src}#navpanes=0&view=FitH`}
          onLoad={() => setLoadedSrc(src)}
          className="relative block h-full w-full"
          title={`${name} document preview`}
        />
      )}
    </div>
  )
}
