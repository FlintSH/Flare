'use client'

import {
  type PointerEvent,
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'

import * as Dialog from '@radix-ui/react-dialog'
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  ImageOff,
  Link,
  Loader2,
  type LucideIcon,
  Minus,
  Plus,
  X,
} from 'lucide-react'

import {
  type CheckerTone,
  checkerClassName,
  checkerToneFor,
} from '@/components/file/checker-tone'

import { cn } from '@/lib/utils'

import { useToast } from '@/hooks/use-toast'

export interface LightboxImage {
  id: string
  name: string
  src: string
  shareUrl?: string
  downloadUrl?: string
  subtitle?: string
}

interface ImageLightboxProps {
  images: LightboxImage[]
  index: number
  onIndexChange: (index: number) => void
  onClose: () => void
  fallbackFocusRef?: RefObject<HTMLElement | null>
  hasPrevious?: boolean
  hasNext?: boolean
  onPrevious?: () => void
  onNext?: () => void
  navigationPending?: boolean
  positionLabel?: string
  /** Offer Copy link; the library passes the viewer's `files.share` permission. */
  canCopyLink?: boolean
  /**
   * What Copy puts on the clipboard for an image's link, and what the control
   * is called: the link itself, as “Copy link”, unless the library gives the
   * format chosen under “Copy as”.
   */
  copyAs?: {
    label: string
    text: (link: string, image: LightboxImage) => string
  }
}

const controlClass =
  'inline-flex h-11 min-w-11 shrink-0 items-center justify-center rounded-full text-white/80 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:pointer-events-none disabled:opacity-30'

// Mount only while open, so each visit remembers its own opener and image state.
export function ImageLightbox({
  images,
  index,
  onIndexChange,
  onClose,
  fallbackFocusRef,
  hasPrevious: hasPreviousProp,
  hasNext: hasNextProp,
  onPrevious,
  onNext,
  navigationPending = false,
  positionLabel,
  canCopyLink = false,
  copyAs,
}: ImageLightboxProps) {
  const { toast } = useToast()
  const hasPrevious = hasPreviousProp ?? index > 0
  const hasNext = hasNextProp ?? index < images.length - 1
  // What had focus when the viewer opened, read before the dialog (which
  // portals in on a later render) moves focus into itself.
  const opener = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    opener.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
  }, [])
  useEffect(() => {
    // The page keeps a stable scrollbar gutter. A full-screen viewer must
    // also cover that space; Radix locks body scrolling, but not the root.
    const root = document.documentElement
    const overflow = root.style.overflow
    const gutter = root.style.scrollbarGutter
    const { scrollX, scrollY } = window
    root.style.overflow = 'hidden'
    root.style.scrollbarGutter = 'auto'
    return () => {
      root.style.overflow = overflow
      root.style.scrollbarGutter = gutter
      window.scrollTo({ left: scrollX, top: scrollY, behavior: 'instant' })
    }
  }, [])
  const current = images[index]
  const previous = () => {
    if (!navigationPending && hasPrevious) {
      if (onPrevious) onPrevious()
      else onIndexChange(index - 1)
    }
  }
  const next = () => {
    if (!navigationPending && hasNext) {
      if (onNext) onNext()
      else onIndexChange(index + 1)
    }
  }

  if (!current) return null

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 w-screen bg-black/90" />
        <Dialog.Content
          aria-describedby="image-viewer-help"
          className="fixed inset-0 z-50 flex h-[100dvh] w-screen flex-col bg-zinc-950 text-white outline-none"
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            const target = opener.current?.isConnected
              ? opener.current
              : fallbackFocusRef?.current
            target?.focus({ preventScroll: true })
          }}
          onKeyDown={(event) => {
            if (
              event.altKey ||
              event.ctrlKey ||
              event.metaKey ||
              event.shiftKey
            )
              return
            if (event.key === 'ArrowLeft') {
              event.preventDefault()
              previous()
            }
            if (event.key === 'ArrowRight') {
              event.preventDefault()
              next()
            }
          }}
        >
          <header className="flex shrink-0 items-center gap-3 px-4 py-3 sm:px-6 sm:py-4">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="truncate text-sm font-semibold">
                {current.name}
              </Dialog.Title>
              <div
                className="mt-1 flex items-center gap-2 text-xs tabular-nums text-white/75"
                aria-live="polite"
                aria-atomic="true"
              >
                <span className="min-w-0 truncate">
                  {positionLabel || `${index + 1} of ${images.length}`}
                </span>
                {current.subtitle && (
                  <span className="min-w-0 truncate border-l border-white/20 pl-2">
                    {current.subtitle}
                  </span>
                )}
              </div>
            </div>
            {current.shareUrl && canCopyLink && (
              <button
                type="button"
                className={controlClass}
                aria-label={copyAs?.label ?? 'Copy link'}
                title={copyAs?.label ?? 'Copy link'}
                onClick={async () => {
                  try {
                    const link = new URL(
                      current.shareUrl!,
                      window.location.origin
                    ).href
                    await navigator.clipboard.writeText(
                      copyAs ? copyAs.text(link, current) : link
                    )
                    toast({ title: 'Link copied' })
                  } catch {
                    toast({
                      title: 'Couldn’t copy the link',
                      description:
                        'Open the share page and copy its address from your browser.',
                      variant: 'destructive',
                    })
                  }
                }}
              >
                <Link className="h-5 w-5" />
              </button>
            )}
            {current.shareUrl && (
              <a
                className={controlClass}
                href={current.shareUrl}
                aria-label="Open share page"
                title="Open share page"
              >
                <ExternalLink className="h-5 w-5" />
              </a>
            )}
            {current.downloadUrl && (
              <a
                className={controlClass}
                href={current.downloadUrl}
                download={current.name}
                aria-label="Download image"
                title="Download image"
              >
                <Download className="h-5 w-5" />
              </a>
            )}
            <Dialog.Close
              className={controlClass}
              aria-label="Close image viewer"
              title="Close (Esc)"
            >
              <X className="h-5 w-5" />
            </Dialog.Close>
          </header>
          <p id="image-viewer-help" className="sr-only">
            Use left and right arrow keys or swipe to browse images. Zoom in to
            inspect details, and choose Fit to see the whole image. Use Shift
            and an arrow key to pan a zoomed image. Press Escape to close.
          </p>
          <ImageStage
            key={`${current.id}:${current.src}`}
            image={current}
            previous={previous}
            next={next}
            hasPrevious={hasPrevious}
            hasNext={hasNext}
            navigationPending={navigationPending}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

const PAN_KEYS: Record<string, { left: number; top: number }> = {
  ArrowLeft: { left: -80, top: 0 },
  ArrowRight: { left: 80, top: 0 },
  ArrowUp: { left: 0, top: -80 },
  ArrowDown: { left: 0, top: 80 },
}

/** Shift and an arrow pan; +, - and 0 zoom, while the image is showing. */
function useStageKeys({
  viewport,
  active,
  changeZoom,
  fitZoom,
}: {
  viewport: RefObject<HTMLDivElement | null>
  active: boolean
  changeZoom: (direction: number) => void
  fitZoom: () => void
}) {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey || !active) return
    const pan = PAN_KEYS[event.key]
    if (event.shiftKey && pan) {
      event.preventDefault()
      viewport.current?.scrollBy(pan)
      return
    }
    if (event.key === '+' || event.key === '=') {
      event.preventDefault()
      changeZoom(1)
    }
    if (event.key === '-') {
      event.preventDefault()
      changeZoom(-1)
    }
    if (event.key === '0') {
      event.preventDefault()
      fitZoom()
    }
  })

  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDown(event)
    document.addEventListener('keydown', listener)
    return () => document.removeEventListener('keydown', listener)
  }, [])
}

/** The viewport's inner size, kept current as it resizes. */
function useViewportSize(viewport: RefObject<HTMLDivElement | null>) {
  const [size, setSize] = useState({ width: 0, height: 0 })
  useEffect(() => {
    const element = viewport.current
    if (!element) return
    const observer = new ResizeObserver(() =>
      setSize({ width: element.clientWidth, height: element.clientHeight })
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [viewport])
  return size
}

/**
 * Dragging with a mouse pans a zoomed image; a horizontal swipe on a touch
 * screen browses when there is nothing to pan.
 */
function usePanGesture({
  canPan,
  previous,
  next,
}: {
  canPan: boolean
  previous: () => void
  next: () => void
}) {
  const gesture = useRef<{
    x: number
    y: number
    left: number
    top: number
    pan: boolean
  } | null>(null)
  return {
    onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return
      const element = event.currentTarget
      gesture.current = {
        x: event.clientX,
        y: event.clientY,
        left: element.scrollLeft,
        top: element.scrollTop,
        pan: canPan && event.pointerType === 'mouse',
      }
      element.setPointerCapture(event.pointerId)
    },
    onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
      const start = gesture.current
      if (!start?.pan) return
      event.currentTarget.scrollLeft = start.left - (event.clientX - start.x)
      event.currentTarget.scrollTop = start.top - (event.clientY - start.y)
    },
    onPointerUp: (event: PointerEvent<HTMLDivElement>) => {
      const start = gesture.current
      gesture.current = null
      if (!start || canPan || event.pointerType === 'mouse') return
      const dx = event.clientX - start.x
      const dy = event.clientY - start.y
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        if (dx < 0) next()
        else previous()
      }
    },
    onPointerCancel: () => {
      gesture.current = null
    },
  }
}

/**
 * The image's scale: fitted to the viewport until a zoom is chosen, which
 * stays between a quarter (or the fit, if smaller) and four times.
 */
function useZoom(
  natural: { width: number; height: number },
  size: { width: number; height: number }
) {
  const [zoom, setZoom] = useState<number | null>(null)
  const ready = natural.width > 0
  const fit =
    ready && size.width > 0
      ? Math.min(1, size.width / natural.width, size.height / natural.height)
      : 1
  const scale = zoom ?? fit
  const canPan =
    ready &&
    (natural.width * scale > size.width + 1 ||
      natural.height * scale > size.height + 1)
  const changeZoom = (direction: number) =>
    setZoom(
      Math.max(
        Math.min(fit, 0.25),
        Math.min(4, scale * (direction > 0 ? 1.5 : 1 / 1.5))
      )
    )
  return { zoom, setZoom, fit, scale, canPan, changeZoom }
}

function StepButton({
  onClick,
  disabled,
  label,
  title,
  icon: Icon,
}: {
  onClick: () => void
  disabled: boolean
  label: string
  title: string
  icon: LucideIcon
}) {
  return (
    <button
      type="button"
      className={cn(controlClass, 'border border-white/10')}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={title}
    >
      <Icon className="h-5 w-5" />
    </button>
  )
}

function ImageStage({
  image,
  previous,
  next,
  hasPrevious,
  hasNext,
  navigationPending,
}: {
  image: LightboxImage
  previous: () => void
  next: () => void
  hasPrevious: boolean
  hasNext: boolean
  navigationPending: boolean
}) {
  const viewport = useRef<HTMLDivElement>(null)
  const [natural, setNatural] = useState({ width: 0, height: 0 })
  const [failed, setFailed] = useState(false)
  const [tone, setTone] = useState<CheckerTone>(null)
  const ready = natural.width > 0
  const { zoom, setZoom, fit, scale, canPan, changeZoom } = useZoom(
    natural,
    useViewportSize(viewport)
  )
  useStageKeys({
    viewport,
    active: ready && !failed,
    changeZoom,
    fitZoom: () => setZoom(null),
  })
  const pan = usePanGesture({ canPan, previous, next })

  useEffect(() => {
    const element = viewport.current
    if (element) {
      element.scrollLeft = (element.scrollWidth - element.clientWidth) / 2
      element.scrollTop = (element.scrollHeight - element.clientHeight) / 2
    }
  }, [scale])

  const drawn = ready
    ? { width: natural.width * scale, height: natural.height * scale }
    : undefined

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="relative min-h-0 flex-1">
        <div
          ref={viewport}
          className={cn(
            'absolute inset-0 overflow-auto overscroll-contain',
            canPan ? 'cursor-grab active:cursor-grabbing' : 'touch-pan-y'
          )}
          style={canPan ? { touchAction: 'pan-x pan-y' } : undefined}
          onDoubleClick={() => {
            if (ready) setZoom(zoom === null ? 1 : null)
          }}
          {...pan}
        >
          {!failed && (
            <div className="flex min-h-full min-w-full" style={drawn}>
              <img
                src={image.src}
                alt={image.name}
                draggable={false}
                onLoad={(event) => {
                  setTone(checkerToneFor(event.currentTarget))
                  setNatural({
                    width: event.currentTarget.naturalWidth,
                    height: event.currentTarget.naturalHeight,
                  })
                }}
                onError={() => setFailed(true)}
                className={cn(
                  checkerClassName(tone),
                  'm-auto block max-w-none shrink-0 select-none'
                )}
                style={{
                  width: drawn?.width,
                  height: drawn?.height,
                  visibility: ready ? 'visible' : 'hidden',
                }}
              />
            </div>
          )}
        </div>
        {(!ready || navigationPending || failed) && (
          <StageStatus
            failed={failed}
            navigationPending={navigationPending}
            canDownload={Boolean(image.downloadUrl)}
          />
        )}
      </div>
      <StageFooter
        previous={previous}
        next={next}
        hasPrevious={hasPrevious}
        hasNext={hasNext}
        navigationPending={navigationPending}
        ready={ready}
        failed={failed}
        zoom={zoom}
        fit={fit}
        scale={scale}
        changeZoom={changeZoom}
        setZoom={setZoom}
      />
    </div>
  )
}

function StageFooter({
  previous,
  next,
  hasPrevious,
  hasNext,
  navigationPending,
  ready,
  failed,
  zoom,
  fit,
  scale,
  changeZoom,
  setZoom,
}: {
  previous: () => void
  next: () => void
  hasPrevious: boolean
  hasNext: boolean
  navigationPending: boolean
  ready: boolean
  failed: boolean
  zoom: number | null
  fit: number
  scale: number
  changeZoom: (direction: number) => void
  setZoom: (zoom: number | null) => void
}) {
  return (
    <footer className="flex shrink-0 items-center justify-center gap-2 px-2 pb-[max(1rem,env(safe-area-inset-bottom))] pt-4 sm:gap-6">
      {(hasPrevious || hasNext) && (
        <StepButton
          onClick={previous}
          disabled={!hasPrevious || navigationPending}
          label="Previous image"
          title="Previous image (←)"
          icon={ChevronLeft}
        />
      )}
      <ZoomControls
        usable={ready && !failed}
        zoom={zoom}
        canZoomOut={scale > Math.min(fit, 0.25)}
        canZoomIn={scale < 4}
        changeZoom={changeZoom}
        setZoom={setZoom}
      />
      {(hasPrevious || hasNext) && (
        <StepButton
          onClick={next}
          disabled={!hasNext || navigationPending}
          label="Next image"
          title="Next image (→)"
          icon={ChevronRight}
        />
      )}
      <span className="sr-only" role="status">
        {ready ? `Zoom ${Math.round(scale * 100)}%` : ''}
      </span>
    </footer>
  )
}

/** Covers the stage while the image loads, the next one is on its way, or it failed. */
function StageStatus({
  failed,
  navigationPending,
  canDownload,
}: {
  failed: boolean
  navigationPending: boolean
  canDownload: boolean
}) {
  return (
    <div
      className={cn(
        'pointer-events-none absolute inset-0 flex items-center justify-center',
        navigationPending && 'bg-zinc-950/40'
      )}
      role="status"
    >
      {failed ? (
        <div className="px-6 text-center text-white/80">
          <ImageOff className="mx-auto mb-3 h-8 w-8" />
          <p className="text-sm font-semibold text-white">
            Couldn’t display this image.
          </p>
          <p className="mt-1 text-xs">
            {canDownload
              ? 'Try downloading the original file.'
              : 'Close the viewer and try again.'}
          </p>
        </div>
      ) : (
        <>
          {/* Only for an image that takes a moment; one already fetched
              never flashes it. */}
          <span className="animate-reveal">
            <Loader2 className="h-6 w-6 animate-spin text-white/60" />
          </span>
          <span className="sr-only">Loading image…</span>
        </>
      )}
    </div>
  )
}

function ZoomControls({
  usable,
  zoom,
  canZoomOut,
  canZoomIn,
  changeZoom,
  setZoom,
}: {
  /** The image has loaded and can be zoomed. */
  usable: boolean
  zoom: number | null
  canZoomOut: boolean
  canZoomIn: boolean
  changeZoom: (direction: number) => void
  setZoom: (zoom: number | null) => void
}) {
  return (
    <div
      className="flex items-center rounded-full border border-white/10 bg-white/5 p-1"
      role="group"
      aria-label="Image zoom"
    >
      <button
        type="button"
        className={controlClass}
        onClick={() => changeZoom(-1)}
        disabled={!usable || !canZoomOut}
        aria-label="Zoom out"
        title="Zoom out (−)"
      >
        <Minus className="h-4 w-4" />
      </button>
      <button
        type="button"
        className={cn(
          controlClass,
          'px-3 text-xs',
          zoom === null && 'bg-white/10 text-white'
        )}
        onClick={() => setZoom(null)}
        disabled={!usable}
        aria-label="Fit image"
        aria-pressed={zoom === null}
        title="Fit image (0)"
      >
        Fit
      </button>
      <button
        type="button"
        className={cn(
          controlClass,
          'px-3 text-xs tabular-nums',
          zoom === 1 && 'bg-white/10 text-white'
        )}
        onClick={() => setZoom(1)}
        disabled={!usable}
        aria-label="Actual size"
        aria-pressed={zoom === 1}
        title="Actual size"
      >
        100%
      </button>
      <button
        type="button"
        className={controlClass}
        onClick={() => changeZoom(1)}
        disabled={!usable || !canZoomIn}
        aria-label="Zoom in"
        title="Zoom in (+)"
      >
        <Plus className="h-4 w-4" />
      </button>
    </div>
  )
}
