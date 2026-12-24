import {
  type ComponentProps,
  type FocusEvent,
  type MouseEvent,
  type PointerEvent,
  type TouchEvent,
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

export function Link({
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
  const prefetchPage = () => {
    if (prefetch) router.prefetch(href)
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
    navigate(href, { transition: startLinkTransition })
  }

  return (
    <a
      href={href}
      target={target}
      download={download}
      onClick={handleClick}
      onPointerEnter={(event: PointerEvent<HTMLAnchorElement>) => {
        onPointerEnter?.(event)
        prefetchPage()
      }}
      onTouchStart={(event: TouchEvent<HTMLAnchorElement>) => {
        onTouchStart?.(event)
        prefetchPage()
      }}
      onFocus={(event: FocusEvent<HTMLAnchorElement>) => {
        onFocus?.(event)
        prefetchPage()
      }}
      {...rest}
    >
      <LinkStatusContext.Provider value={status}>
        {children}
      </LinkStatusContext.Provider>
    </a>
  )
}

export default Link
