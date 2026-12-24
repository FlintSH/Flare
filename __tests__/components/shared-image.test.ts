// @vitest-environment jsdom
import { type ComponentProps, createElement } from 'react'

import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import Image from '@/components/shared/image'

const THUMBNAIL = '/api/files/f1/thumbnail'

function img(props: ComponentProps<typeof Image>) {
  const { container } = render(createElement(Image, props))
  return container.querySelector('img')!
}

afterEach(cleanup)

describe('Image', () => {
  it('offers a thumbnail in the widths Flare makes', () => {
    const element = img({
      resized: true,
      src: THUMBNAIL,
      alt: 'holiday-photo.jpg',
      sizes: '40px',
    })
    expect(element.getAttribute('srcset')).toBe(
      [256, 384, 640, 828, 1080, 1920]
        .map((w) => `${THUMBNAIL}?w=${w} ${w}w`)
        .join(', ')
    )
    expect(element.getAttribute('sizes')).toBe('40px')
    expect(element.getAttribute('loading')).toBe('lazy')
  })

  it('uses any other picture as it is, right away when the page holds it', () => {
    const icon = img({ src: '/icon.svg', alt: 'Flare Logo' })
    expect(icon.getAttribute('srcset')).toBeNull()
    expect(icon.getAttribute('loading')).toBe('lazy')
    cleanup()
    const preview = img({ src: 'blob:http://localhost/abc', alt: '' })
    expect(preview.getAttribute('loading')).toBeNull()
  })

  it('hides the alt text while loading and shows it once loading fails', () => {
    const onError = vi.fn()
    const { container, rerender } = render(
      createElement(Image, {
        resized: true,
        src: THUMBNAIL,
        alt: 'holiday-photo.jpg',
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
        resized: true,
        src: '/api/files/f2/thumbnail',
        alt: 'other.jpg',
        onError,
      })
    )
    expect(container.querySelector('img')!.style.color).toBe('transparent')
  })
})
