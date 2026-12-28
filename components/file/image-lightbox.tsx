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
  Minus,
  Plus,
  X,
} from 'lucide-react'

import {
  type CheckerTone,
  checkerClassName,
  checkerToneFor,
} from '@/components/file/checker-tone'
import { copyAndSay } from '@/components/shared/copy-and-say'

import { cn } from '@/lib/utils'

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
  /** Goes to the image before or after this one. */
  onMove?: (step: -1 | 1) => void
  onClose: () => void
  fallbackFocusRef?: RefObject<HTMLElement | null>
  hasPrevious?: boolean
  hasNext?: boolean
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
  onMove,
  onClose,
  fallbackFocusRef,
  hasPrevious: hasPreviousProp,
  hasNext: hasNextProp,
  navigationPending = false,
  positionLabel,
  canCopyLink = false,
  copyAs,
}: ImageLightboxProps) {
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
  // Buttons, arrow keys and swipes all have the same available moves.
  const previous =
    hasPrevious && !navigationPending ? () => onMove?.(-1) : undefined
  const next = hasNext && !navigationPending ? () => onMove?.(1) : undefined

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
              previous?.()
            }
            if (event.key === 'ArrowRight') {
              event.preventDefault()
              next?.()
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
                onClick={() => {
                  const link = new URL(
                    current.shareUrl!,
                    window.location.origin
                  ).href
                  void copyAndSay(copyAs ? copyAs.text(link, current) : link, {
                    done: 'Link copied',
                    failed: 'Couldn’t copy the link',
                    hint: 'Open the share page and copy its address from your browser.',
                  })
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
            steps={hasPrevious || hasNext ? { previous, next } : undefined}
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

type Zoom = ReturnType<typeof useZoom>

/** Shift and an arrow pan; +, - and 0 zoom, while the image is showing. */
function useStageKeys(
  viewport: RefObject<HTMLDivElement | null>,
  active: boolean,
  { changeZoom, setZoom }: Zoom
) {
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
      setZoom(null)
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

/** Present while browsing a gallery, even when both moves are waiting. */
interface ImageSteps {
  previous?: () => void
  next?: () => void
}

/**
 * Dragging with a mouse pans a zoomed image; a horizontal swipe on a touch
 * screen browses when there is nothing to pan.
 */
function usePanGesture(canPan: boolean, steps?: ImageSteps) {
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
        if (dx < 0) steps?.next?.()
        else steps?.previous?.()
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
  const minimum = Math.min(fit, 0.25)
  const maximum = 4
  const changeZoom = (direction: -1 | 1) => {
    const factor = direction > 0 ? 1.5 : 1 / 1.5
    setZoom(Math.max(minimum, Math.min(maximum, scale * factor)))
  }
  return {
    ready,
    zoom,
    setZoom,
    scale,
    canPan,
    changeZoom,
    canZoomOut: scale > minimum,
    canZoomIn: scale < maximum,
  }
}

const stageButtons = {
  previous: { icon: ChevronLeft, label: 'Previous image', shortcut: '←' },
  next: { icon: ChevronRight, label: 'Next image', shortcut: '→' },
  zoomOut: { icon: Minus, label: 'Zoom out', shortcut: '−' },
  zoomIn: { icon: Plus, label: 'Zoom in', shortcut: '+' },
}

function StageButton({
  action,
  onClick,
}: {
  action: keyof typeof stageButtons
  onClick: (() => void) | undefined
}) {
  const { icon: Icon, label, shortcut } = stageButtons[action]
  const step = action === 'previous' || action === 'next'
  return (
    <button
      type="button"
      className={
        step ? cn(controlClass, 'border border-white/10') : controlClass
      }
      onClick={onClick}
      disabled={!onClick}
      aria-label={label}
      title={`${label} (${shortcut})`}
    >
      <Icon className={step ? 'h-5 w-5' : 'h-4 w-4'} />
    </button>
  )
}

function ImageStage({
  image,
  steps,
  navigationPending,
}: {
  image: LightboxImage
  steps?: ImageSteps
  navigationPending: boolean
}) {
  const viewport = useRef<HTMLDivElement>(null)
  const [natural, setNatural] = useState({ width: 0, height: 0 })
  const [failed, setFailed] = useState(false)
  const [tone, setTone] = useState<CheckerTone>(null)
  const controls = useZoom(natural, useViewportSize(viewport))
  const { ready, zoom, setZoom, scale, canPan } = controls
  const usable = ready && !failed
  useStageKeys(viewport, usable, controls)
  const pan = usePanGesture(canPan, steps)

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
      <footer className="flex shrink-0 items-center justify-center gap-2 px-2 pb-[max(1rem,env(safe-area-inset-bottom))] pt-4 sm:gap-6">
        {steps && <StageButton action="previous" onClick={steps.previous} />}
        <ZoomControls {...controls} usable={usable} />
        {steps && <StageButton action="next" onClick={steps.next} />}
        <span className="sr-only" role="status">
          {ready ? `Zoom ${Math.round(scale * 100)}%` : ''}
        </span>
      </footer>
    </div>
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
}: Zoom & {
  /** The image has loaded and can be zoomed. */
  usable: boolean
}) {
  const preset = (value: 1 | null) => {
    const fit = value === null
    const selected = zoom === value
    const label = fit ? 'Fit image' : 'Actual size'
    return (
      <button
        type="button"
        className={cn(
          controlClass,
          fit ? 'px-3 text-xs' : 'px-3 text-xs tabular-nums',
          selected && 'bg-white/10 text-white'
        )}
        onClick={() => setZoom(value)}
        disabled={!usable}
        aria-label={label}
        aria-pressed={selected}
        title={fit ? `${label} (0)` : label}
      >
        {fit ? 'Fit' : '100%'}
      </button>
    )
  }
  return (
    <div
      className="flex items-center rounded-full border border-white/10 bg-white/5 p-1"
      role="group"
      aria-label="Image zoom"
    >
      <StageButton
        action="zoomOut"
        onClick={usable && canZoomOut ? () => changeZoom(-1) : undefined}
      />
      {preset(null)}
      {preset(1)}
      <StageButton
        action="zoomIn"
        onClick={usable && canZoomIn ? () => changeZoom(1) : undefined}
      />
    </div>
  )
}
