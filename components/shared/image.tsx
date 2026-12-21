'use client'

import { type ImgHTMLAttributes, forwardRef } from 'react'

import { cn } from '@/lib/utils'

const RESPONSIVE_WIDTHS = [256, 384, 640, 750, 828, 1080] as const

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

function resolveImageAttributes(params: {
  src: string
  width?: number | `${number}`
  loader?: ImageLoader
  quality?: number
  unoptimized: boolean
  priority: boolean
  loading?: ImgHTMLAttributes<HTMLImageElement>['loading']
  fetchPriority?: ImgHTMLAttributes<HTMLImageElement>['fetchPriority']
  srcSet?: string
}) {
  const { src, width, loader, quality, unoptimized, priority } = params
  const useLoader = Boolean(loader && !unoptimized)
  const numericWidth = width !== undefined ? Number(width) : undefined
  const targetWidth =
    numericWidth && Number.isFinite(numericWidth)
      ? numericWidth
      : RESPONSIVE_WIDTHS[RESPONSIVE_WIDTHS.length - 1]

  return {
    src:
      useLoader && loader ? loader({ src, width: targetWidth, quality }) : src,
    srcSet:
      params.srcSet ??
      (useLoader && loader
        ? RESPONSIVE_WIDTHS.map(
            (w) => `${loader({ src, width: w, quality })} ${w}w`
          ).join(', ')
        : undefined),
    loading: params.loading ?? (priority ? 'eager' : undefined),
    fetchPriority: params.fetchPriority ?? (priority ? 'high' : undefined),
  }
}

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
    ...rest
  },
  ref
) {
  const resolved = resolveImageAttributes({
    src,
    width,
    loader,
    quality,
    unoptimized,
    priority,
    loading,
    fetchPriority,
    srcSet,
  })

  return (
    <img
      ref={ref}
      src={resolved.src}
      srcSet={resolved.srcSet}
      sizes={sizes}
      alt={alt}
      width={fill ? undefined : width}
      height={fill ? undefined : height}
      loading={resolved.loading}
      decoding={decoding}
      fetchPriority={resolved.fetchPriority}
      className={
        fill ? cn('absolute inset-0 h-full w-full', className) : className
      }
      {...rest}
    />
  )
})

export default Image
