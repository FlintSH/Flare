// @vitest-environment jsdom
import { createElement } from 'react'

import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import Image, { type ImageProps } from '@/components/shared/image'

import { thumbnailLoader } from '@/lib/files/urls'

// What next/image (Next.js 16, default widths) rendered for Flare's call
// sites before the move to Vite, which the replacement keeps.
const THUMBNAIL = '/api/files/f1/thumbnail'
const offered = (widths: number[]) =>
  widths.map((w) => `${THUMBNAIL}?w=${w} ${w}w`).join(', ')
const EVERY_WIDTH = [
  32, 48, 64, 96, 128, 256, 384, 640, 750, 828, 1080, 1200, 1920, 2048, 3840,
]

function img(props: ImageProps) {
  const { container } = render(createElement(Image, props))
  return container.querySelector('img')!
}

afterEach(cleanup)

describe('Image', () => {
  it('offers moderation thumbnails every width next/image did', () => {
    const element = img({
      loader: thumbnailLoader,
      src: THUMBNAIL,
      alt: 'holiday-photo.jpg',
      fill: true,
      className: 'object-cover',
      sizes: '40px',
      priority: false,
      loading: 'lazy',
    })
    expect(element.getAttribute('srcset')).toBe(offered(EVERY_WIDTH))
    expect(element.getAttribute('src')).toBe(`${THUMBNAIL}?w=3840`)
    expect(element.getAttribute('sizes')).toBe('40px')
    expect(element.getAttribute('loading')).toBe('lazy')
    expect(element.getAttribute('decoding')).toBe('async')
  })

  it('offers file cards widths from a quarter of the smallest screen up', () => {
    const element = img({
      loader: thumbnailLoader,
      src: THUMBNAIL,
      alt: 'holiday-photo.jpg',
      fill: true,
      sizes:
        '(min-width: 1280px) 25vw, (min-width: 1024px) 33vw, (min-width: 640px) 50vw, 100vw',
    })
    expect(element.getAttribute('srcset')).toBe(
      offered(EVERY_WIDTH.filter((w) => w >= 160))
    )
  })

  it('offers screen widths for 100vw, and 1x and 2x for a fixed width', () => {
    const wide = img({
      loader: thumbnailLoader,
      src: THUMBNAIL,
      alt: '',
      fill: true,
    })
    expect(wide.getAttribute('sizes')).toBe('100vw')
    expect(wide.getAttribute('srcset')).toBe(
      offered([640, 750, 828, 1080, 1200, 1920, 2048, 3840])
    )
    cleanup()

    const fixed = img({
      loader: thumbnailLoader,
      src: THUMBNAIL,
      alt: '',
      width: 200,
      height: 120,
    })
    expect(fixed.getAttribute('srcset')).toBe(
      `${THUMBNAIL}?w=256 1x, ${THUMBNAIL}?w=640 2x`
    )
    expect(fixed.getAttribute('src')).toBe(`${THUMBNAIL}?w=640`)
    expect(fixed.getAttribute('sizes')).toBeNull()
  })

  it('waits to load until an image is near the screen, unless it is a preview the page holds', () => {
    expect(
      img({
        src: '/icon.svg',
        width: 24,
        height: 24,
        alt: 'Flare Logo',
      }).getAttribute('loading')
    ).toBe('lazy')
    cleanup()
    for (const src of [
      'blob:http://localhost/abc',
      'data:image/png;base64,AA',
    ]) {
      const element = img({ src, alt: '', fill: true, unoptimized: true })
      expect(element.getAttribute('loading'), src).toBeNull()
      cleanup()
    }
    expect(
      img({ src: '/icon.svg', alt: '', priority: true }).getAttribute('loading')
    ).not.toBe('lazy')
  })

  it('uses a picture that Flare doesn’t resize as it is', () => {
    const element = img({
      src: `${THUMBNAIL}?w=384`,
      alt: '',
      fill: true,
      unoptimized: true,
      sizes: '28px',
    })
    expect(element.getAttribute('src')).toBe(`${THUMBNAIL}?w=384`)
    expect(element.getAttribute('srcset')).toBeNull()
    expect(element.getAttribute('sizes')).toBeNull()
    expect(element.getAttribute('loading')).toBe('lazy')
  })

  it('keeps the srcset and sizes a page writes for a picture Flare doesn’t resize', () => {
    const element = img({
      src: '/banner.png',
      alt: '',
      srcSet: '/banner-640.png 640w, /banner-1280.png 1280w',
      sizes: '50vw',
    })
    expect(element.getAttribute('srcset')).toBe(
      '/banner-640.png 640w, /banner-1280.png 1280w'
    )
    expect(element.getAttribute('sizes')).toBe('50vw')
  })

  it('hides the alt text while loading and shows it once loading fails', () => {
    const onError = vi.fn()
    const { container, rerender } = render(
      createElement(Image, {
        loader: thumbnailLoader,
        src: THUMBNAIL,
        alt: 'holiday-photo.jpg',
        fill: true,
        sizes: '40px',
        style: { objectFit: 'cover' },
        onError,
      })
    )
    const element = container.querySelector('img')!
    expect(element.style.color).toBe('transparent')
    expect(element.style.objectFit).toBe('cover')

    fireEvent.error(element)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(element.style.color).toBe('')
    expect(element.style.objectFit).toBe('cover')

    // Another picture in the same place starts hidden again.
    rerender(
      createElement(Image, {
        loader: thumbnailLoader,
        src: '/api/files/f2/thumbnail',
        alt: 'other.jpg',
        fill: true,
        sizes: '40px',
        onError,
      })
    )
    expect(container.querySelector('img')!.style.color).toBe('transparent')
  })
})
