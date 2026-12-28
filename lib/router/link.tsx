import {
  type ComponentProps,
  type MouseEvent,
  useMemo,
  useTransition,
} from 'react'

import { LinkStatusContext, resolveSpaUrl, useRouterContext } from './context'
import { useLinkStatus } from './navigation'

export { useLinkStatus }

export type LinkProps = Omit<ComponentProps<'a'>, 'href'> & {
  href: string
  /**
   * Fetches the page as soon as someone shows they mean to go there: a pointer
   * over the link, focus, a touch.
   */
  prefetch?: boolean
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

export default function Link({
  href,
  prefetch = false,
  target,
  download,
  onClick,
  onPointerEnter,
  onTouchStart,
  onFocus,
  children,
  ...rest
}: LinkProps) {
  const { navigate, router } = useRouterContext()
  const [pending, startLinkTransition] = useTransition()
  const status = useMemo(() => ({ pending }), [pending])

  // Each sign of intent asks again: a page fetched a while ago is fetched
  // afresh, one still fresh costs nothing.
  const onIntent = <E,>(handler?: (event: E) => void) =>
    prefetch
      ? (event: E) => {
          handler?.(event)
          router.prefetch(href)
        }
      : handler

  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event)
    if (
      event.defaultPrevented ||
      isModifiedClick(event) ||
      download !== undefined ||
      (target && target !== '_self') ||
      !resolveSpaUrl(href)
    ) {
      return
    }
    event.preventDefault()
    navigate(href, { transition: startLinkTransition })
  }

  return (
    <a
      href={href}
      target={target}
      download={download}
      onClick={handleClick}
      onPointerEnter={onIntent(onPointerEnter)}
      onTouchStart={onIntent(onTouchStart)}
      onFocus={onIntent(onFocus)}
      {...rest}
    >
      <LinkStatusContext.Provider value={status}>
        {children}
      </LinkStatusContext.Provider>
    </a>
  )
}
