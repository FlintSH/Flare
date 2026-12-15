import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { createPortal } from 'react-dom'

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'

import { cn } from '@/lib/utils'

import { useHydrated } from '@/hooks/use-hydrated'

interface DateRailProps {
  /**
   * Hands the library what opens the date dialog, for the Sort menu's
   * Browse by date on screens without room for the rail; null when it goes.
   */
  onBrowse: (open: (() => void) | null) => void
  label: string
  firstLabel: string
  lastLabel: string
  row: number
  rowCount: number
  scrolling: boolean
  onSeek: (row: number) => void
}

/** A quiet companion to the native scrollbar; never intercepts page scrolling. */
export function DateRail({
  onBrowse,
  label,
  firstLabel,
  lastLabel,
  row,
  rowCount,
  scrolling,
  onSeek,
}: DateRailProps) {
  // The rail is portaled into the page body, which the server doesn't have.
  const hydrated = useHydrated()
  const [browsing, setBrowsing] = useState(false)
  const openedAt = useRef(row)
  const current = useRef(row)
  useEffect(() => {
    current.current = row
  }, [row])
  useEffect(() => {
    onBrowse(() => {
      openedAt.current = current.current
      setBrowsing(true)
    })
    return () => onBrowse(null)
  }, [onBrowse])
  // What had focus when the dialog opened (the Sort button), read before the
  // dialog takes it.
  const opener = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (browsing) opener.current = document.activeElement as HTMLElement | null
  }, [browsing])
  const track = useRef<HTMLDivElement>(null)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [dragging, setDragging] = useState(false)
  const visible = hovered || focused || dragging || scrolling
  const progress = row / Math.max(1, rowCount - 1)
  const seek = (clientY: number) => {
    const rect = track.current?.getBoundingClientRect()
    if (!rect) return
    const ratio = Math.max(
      0,
      Math.min(1, (clientY - rect.top - 14) / (rect.height - 28))
    )
    onSeek(Math.round(ratio * (rowCount - 1)))
  }
  if (!hydrated) return null
  return (
    <>
      <Dialog modal={false} open={browsing} onOpenChange={setBrowsing}>
        <DialogContent
          className="max-w-sm"
          onCloseAutoFocus={(event) => {
            // A click outside put focus where it was made.
            if (document.activeElement !== document.body) return
            event.preventDefault()
            // Seeking can move what opened the dialog above the viewport:
            // focus goes to a file in view, without undoing that date jump.
            const file =
              openedAt.current === row
                ? undefined
                : [
                    ...document.querySelectorAll<HTMLAnchorElement>(
                      '[data-file-index] a'
                    ),
                  ].find((element) => {
                    const rect = element.getBoundingClientRect()
                    return rect.top >= 96 && rect.bottom <= window.innerHeight
                  })
            ;(file ?? opener.current)?.focus({ preventScroll: true })
          }}
        >
          <DialogTitle>Browse by date</DialogTitle>
          <DialogDescription>
            Drag to a date, then close to browse those files.
          </DialogDescription>
          <p className="text-sm font-medium" aria-live="polite">
            {label}
          </p>
          <input
            type="range"
            aria-label="Browse files by date"
            aria-valuetext={label}
            aria-valuenow={row + 1}
            min={1}
            max={rowCount}
            value={row + 1}
            onChange={(event) => onSeek(Number(event.target.value) - 1)}
            className="h-11 w-full cursor-pointer accent-primary"
          />
          <div className="flex justify-between text-xs text-muted-foreground">
            <span>{firstLabel}</span>
            <span>{lastLabel}</span>
          </div>
        </DialogContent>
      </Dialog>
      {createPortal(
        <div
          className="fixed hidden min-[1360px]:block bottom-[18vh] right-0 top-[max(8rem,28vh)] z-30 w-10 sm:right-2"
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
        >
          <div
            ref={track}
            role="slider"
            tabIndex={0}
            aria-label="Browse files by date"
            aria-orientation="vertical"
            aria-valuemin={1}
            aria-valuemax={rowCount}
            aria-valuenow={row + 1}
            aria-valuetext={label}
            className="relative h-full w-full touch-none cursor-ns-resize rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onKeyDown={(event) => {
              const next =
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? rowCount - 1
                    : event.key === 'ArrowDown' || event.key === 'ArrowRight'
                      ? row + 1
                      : event.key === 'ArrowUp' || event.key === 'ArrowLeft'
                        ? row - 1
                        : event.key === 'PageDown'
                          ? row + 10
                          : event.key === 'PageUp'
                            ? row - 10
                            : null
              if (next === null) return
              event.preventDefault()
              onSeek(Math.max(0, Math.min(rowCount - 1, next)))
            }}
            onPointerDown={(event) => {
              if (event.button !== 0) return
              event.preventDefault()
              event.currentTarget.focus({ preventScroll: true })
              event.currentTarget.setPointerCapture(event.pointerId)
              setDragging(true)
              seek(event.clientY)
            }}
            onPointerMove={(event) => {
              if (dragging) seek(event.clientY)
            }}
            onPointerUp={(event) => {
              setDragging(false)
              if (event.currentTarget.hasPointerCapture(event.pointerId))
                event.currentTarget.releasePointerCapture(event.pointerId)
            }}
            onPointerCancel={() => setDragging(false)}
            onLostPointerCapture={() => setDragging(false)}
          >
            <div
              className={cn(
                'absolute bottom-3.5 left-1/2 top-3.5 w-px -translate-x-1/2 bg-border transition-opacity motion-reduce:transition-none',
                // At rest the track stays faintly visible where the rail sits in
                // the page gutter, so the thumb reads as a scrubber on a rail.
                // Narrower screens put the rail over the content column (the
                // header panel above the grid), so there it appears only while
                // scrolling, hovered, focused or dragged.
                visible ? 'opacity-100' : 'opacity-0 min-[1360px]:opacity-70'
              )}
            />
            <span
              aria-hidden="true"
              className={cn(
                'pointer-events-none absolute right-10 top-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground transition-opacity motion-reduce:transition-none',
                visible ? 'opacity-100' : 'opacity-0'
              )}
            >
              {firstLabel}
            </span>
            <span
              aria-hidden="true"
              className={cn(
                'pointer-events-none absolute bottom-0 right-10 whitespace-nowrap text-xs tabular-nums text-muted-foreground transition-opacity motion-reduce:transition-none',
                visible ? 'opacity-100' : 'opacity-0'
              )}
            >
              {lastLabel}
            </span>
            <div
              className="absolute left-1/2 -translate-x-1/2"
              style={{ top: `calc(14px + (100% - 28px) * ${progress})` }}
            >
              <div
                className={cn(
                  'h-7 w-1 -translate-y-1/2 rounded-full transition-colors motion-reduce:transition-none',
                  visible
                    ? 'bg-primary/80'
                    : 'bg-transparent min-[1360px]:bg-muted-foreground/40'
                )}
              />
              <div
                aria-hidden="true"
                className={cn(
                  'pointer-events-none absolute right-4 top-0 -translate-y-1/2 whitespace-nowrap rounded-lg border border-border bg-overlay px-3 py-1.5 text-xs font-medium text-popover-foreground shadow-lg shadow-black/20 dark:shadow-black/60 transition-opacity motion-reduce:transition-none',
                  visible ? 'opacity-100' : 'opacity-0'
                )}
              >
                {label}
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  )
}
