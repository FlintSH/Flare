'use client'

import { type RefObject, useEffect, useRef } from 'react'

import { useAppearance } from '@/components/providers/appearance-context'

// Marks <html> when the fixed page layer stops short of the window's right
// edge (a classic scrollbar, or a gutter reserved by scrollbar-gutter), so
// the layer can fade before the gutter instead of ending in a hard edge.
// Overlay scrollbars (phones, macOS defaults) leave no gap and get no fade.
function useScrollbarGutterFlag(
  layer: RefObject<HTMLDivElement | null>,
  background: string
) {
  useEffect(() => {
    const root = document.documentElement
    const el = layer.current
    if (!el) return
    const update = () =>
      root.toggleAttribute(
        'data-classic-scrollbar',
        window.innerWidth - el.getBoundingClientRect().right > 0.5
      )
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    window.addEventListener('resize', update)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
      root.removeAttribute('data-classic-scrollbar')
    }
  }, [layer, background])
}

export function DynamicBackground() {
  const { theme } = useAppearance()
  const layer = useRef<HTMLDivElement>(null)
  const background = theme.enabled ? theme.background : 'glow'
  useScrollbarGutterFlag(layer, background)
  if (theme.enabled && theme.background === 'plain')
    return <div ref={layer} className="fixed inset-0 -z-10 bg-background" />
  if (theme.enabled && theme.background === 'grid')
    return (
      <div
        ref={layer}
        className="fixed inset-0 -z-10 bg-background"
        style={{
          backgroundImage:
            'linear-gradient(hsl(var(--border) / .28) 1px, transparent 1px), linear-gradient(90deg, hsl(var(--border) / .28) 1px, transparent 1px)',
          backgroundSize: '48px 48px',
        }}
      />
    )
  // Silk: a ribbon of fine lines in the palette's own hue under two soft
  // glows, so the clear glass has something to show. See .page-light.
  return <div ref={layer} className="page-light fixed inset-0 -z-10" />
}
