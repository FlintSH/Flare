import { type ComponentProps, useState } from 'react'

import { THUMBNAIL_WIDTHS, thumbnailLoader } from '@/lib/files/urls'
import { cn } from '@/lib/utils'

type ImageProps = Omit<ComponentProps<'img'>, 'src' | 'alt' | 'srcSet'> & {
  src: string
  alt: string
  /** Covers the positioned element around it. */
  fill?: boolean
  /** Offers the widths Flare makes of a thumbnail; goes with `sizes`. */
  resized?: boolean
}

/**
 * A picture that loads as it nears the screen and keeps its alt text and the
 * broken-image glyph invisible unless it fails to load.
 */
export default function Image({
  src,
  fill,
  resized,
  className,
  style,
  onError,
  ...props
}: ImageProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  return (
    <img
      // A data or blob URL is already in memory.
      loading={/^(data|blob):/.test(src) ? undefined : 'lazy'}
      decoding="async"
      className={cn(fill && 'absolute inset-0 h-full w-full', className)}
      style={failedSrc === src ? style : { color: 'transparent', ...style }}
      onError={(event) => {
        setFailedSrc(src)
        onError?.(event)
      }}
      {...props}
      // Last, and in this order: some browsers start loading at each one.
      srcSet={
        resized
          ? THUMBNAIL_WIDTHS.map(
              (width) => `${thumbnailLoader({ src, width })} ${width}w`
            ).join(', ')
          : undefined
      }
      src={src}
    />
  )
}
