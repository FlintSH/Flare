'use client'

import {
  type ComponentPropsWithoutRef,
  type FocusEvent,
  type MouseEvent,
  type PointerEvent,
  type TouchEvent,
  forwardRef,
  useEffect,
  useMemo,
  useTransition,
} from 'react'

import { LinkStatusContext, resolveSpaUrl, useRouterContext } from './context'
import { useLinkStatus } from './navigation'

export { useLinkStatus }

export type LinkProps = Omit<ComponentPropsWithoutRef<'a'>, 'href'> & {
  href: string
  prefetch?: boolean | null
  replace?: boolean
  scroll?: boolean
}

function isModifiedClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return (
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  )
}

export const Link = forwardRef<HTMLAnchorElement, LinkProps>(function Link(
  {
    href,
    prefetch,
    replace = false,
    scroll = true,
    target,
    download,
    onClick,
    onPointerEnter,
    onTouchStart,
    onFocus,
    children,
    ...rest
  },
  ref
) {
  const { navigate, router } = useRouterContext()
  const [pending, startLinkTransition] = useTransition()

  useEffect(() => {
    if (prefetch === true) {
      router.prefetch(href)
    }
  }, [prefetch, href, router])

  const status = useMemo(() => ({ pending }), [pending])

  // Each sign of intent asks again, as Next.js's Link did: a page fetched a
  // while ago is fetched afresh, one still fresh costs nothing.
  const prefetchAgain = () => {
    if (prefetch === true) router.prefetch(href)
  }

  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event)
    if (
      event.defaultPrevented ||
      isModifiedClick(event) ||
      download !== undefined ||
      (target && target !== '_self')
    ) {
      return
    }
    if (!resolveSpaUrl(href)) return

    event.preventDefault()
    navigate(href, {
      replace,
      scroll,
      transition: startLinkTransition,
    })
  }

  return (
    <a
      ref={ref}
      href={href}
      target={target}
      download={download}
      onClick={handleClick}
      onPointerEnter={(event: PointerEvent<HTMLAnchorElement>) => {
        onPointerEnter?.(event)
        prefetchAgain()
      }}
      onTouchStart={(event: TouchEvent<HTMLAnchorElement>) => {
        onTouchStart?.(event)
        prefetchAgain()
      }}
      onFocus={(event: FocusEvent<HTMLAnchorElement>) => {
        onFocus?.(event)
        prefetchAgain()
      }}
      {...rest}
    >
      <LinkStatusContext.Provider value={status}>
        {children}
      </LinkStatusContext.Provider>
    </a>
  )
})

export default Link
