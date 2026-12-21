'use client'

import { type ImgHTMLAttributes, forwardRef, useState } from 'react'

import { cn } from '@/lib/utils'

// The widths next/image offered by default (Next.js 16), which pages and
// Flare's thumbnail resizer were tuned to: screen widths, and the smaller
// widths for pictures a fraction of the screen wide.
const DEVICE_SIZES = [640, 750, 828, 1080, 1200, 1920, 2048, 3840] as const
const IMAGE_SIZES = [32, 48, 64, 96, 128, 256, 384] as const
const ALL_SIZES: readonly number[] = [...IMAGE_SIZES, ...DEVICE_SIZES].sort(
  (a, b) => a - b
)

export interface ImageLoaderProps {
  src: string
  width: number
  quality?: number
}

export type ImageLoader = (params: ImageLoaderProps) => string

export type ImageProps = Omit<
  ImgHTMLAttributes<HTMLImageElement>,
  'src' | 'width' | 'height'
> & {
  src: string
  alt: string
  width?: number | `${number}`
  height?: number | `${number}`
  fill?: boolean
  loader?: ImageLoader
  quality?: number
  sizes?: string
  unoptimized?: boolean
  priority?: boolean
}

function toWidth(width: ImageProps['width']): number | undefined {
  const value = typeof width === 'string' ? Number(width) : width
  return value !== undefined && Number.isFinite(value) ? value : undefined
}

/**
 * The widths to offer the browser, chosen as next/image chose them: for
 * `sizes` in `vw`, every width from that share of the smallest screen up; for
 * other `sizes`, every width; for a fixed width, that width and twice it.
 */
function candidateWidths(
  width: number | undefined,
  sizes: string | undefined
): { widths: readonly number[]; kind: 'w' | 'x' } {
  if (sizes) {
    const shares = [...sizes.matchAll(/(^|\s)(1?\d?\d)vw/g)].map((match) =>
      Number(match[2])
    )
    if (!shares.length) return { widths: ALL_SIZES, kind: 'w' }
    const smallest = Math.min(...shares) / 100
    return {
      widths: ALL_SIZES.filter((size) => size >= DEVICE_SIZES[0] * smallest),
      kind: 'w',
    }
  }
  if (width === undefined) return { widths: DEVICE_SIZES, kind: 'w' }
  const widest = ALL_SIZES[ALL_SIZES.length - 1]
  const widths = [width, width * 2].map(
    (wanted) => ALL_SIZES.find((size) => size >= wanted) ?? widest
  )
  return { widths: [...new Set(widths)], kind: 'x' }
}

/** The `src`, `srcSet` and `sizes` that offer the loader's resized copies. */
function resizedSources(
  loader: ImageLoader,
  {
    src,
    width,
    sizes,
    srcSet,
    quality,
  }: Pick<ImageProps, 'src' | 'width' | 'sizes' | 'srcSet' | 'quality'>
): Pick<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'srcSet' | 'sizes'> {
  const { widths, kind } = candidateWidths(toWidth(width), sizes)
  const descriptor = (w: number, index: number) =>
    kind === 'w' ? `${w}w` : `${index + 1}x`
  return {
    src: loader({ src, width: widths[widths.length - 1], quality }),
    srcSet:
      srcSet ??
      widths
        .map(
          (w, index) =>
            `${loader({ src, width: w, quality })} ${descriptor(w, index)}`
        )
        .join(', '),
    sizes: !sizes && kind === 'w' ? '100vw' : sizes,
  }
}

/**
 * When to load, as next/image decided: right away and first for `priority`,
 * right away for a picture already in memory, otherwise once it nears the
 * screen unless the page asks for `loading="eager"`.
 */
function loadingAttributes(
  priority: boolean,
  inMemory: boolean,
  { loading, fetchPriority }: Pick<ImageProps, 'loading' | 'fetchPriority'>
): Pick<ImgHTMLAttributes<HTMLImageElement>, 'loading' | 'fetchPriority'> {
  if (priority) {
    return { loading: 'eager', fetchPriority: fetchPriority ?? 'high' }
  }
  const deferred = !inMemory && (loading === undefined || loading === 'lazy')
  return { loading: deferred ? 'lazy' : loading, fetchPriority }
}

/**
 * An `<img>` that behaves as next/image did on Flare's pages: it loads when it
 * nears the screen, offers the loader's resized copies, and keeps its alt text
 * invisible unless the picture fails to load.
 */
export const Image = forwardRef<HTMLImageElement, ImageProps>(function Image(
  {
    src,
    alt,
    width,
    height,
    fill = false,
    loader,
    quality,
    sizes,
    unoptimized = false,
    priority = false,
    loading,
    decoding = 'async',
    fetchPriority,
    srcSet,
    className,
    style,
    onError,
    ...rest
  },
  ref
) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null)

  // A data or blob URL is already in memory, so it is neither resized nor
  // deferred.
  const inMemory = src.startsWith('data:') || src.startsWith('blob:')
  const sources =
    loader && !unoptimized && !inMemory
      ? resizedSources(loader, { src, width, sizes, srcSet, quality })
      : // A page's own srcset keeps the sizes written for it.
        { src, srcSet, sizes: srcSet ? sizes : undefined }

  // Until it fails, an unloaded picture shows neither its alt text nor a
  // broken-image glyph. Once it fails the alt text shows, unless the page
  // swaps the picture for something else.
  const showAlt = failedSrc === src

  return (
    <img
      ref={ref}
      {...sources}
      alt={alt}
      {...(fill
        ? { className: cn('absolute inset-0 h-full w-full', className) }
        : { width, height, className })}
      {...loadingAttributes(priority, inMemory, { loading, fetchPriority })}
      decoding={decoding}
      style={showAlt ? style : { color: 'transparent', ...style }}
      onError={(event) => {
        setFailedSrc(src)
        onError?.(event)
      }}
      {...rest}
    />
  )
})

export default Image
