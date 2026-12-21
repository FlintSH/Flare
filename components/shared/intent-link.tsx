'use client'

import { type ComponentProps, useState } from 'react'

import Link, { useLinkStatus } from '@/lib/router/link'

/**
 * A link to a place in the app that fetches the whole page as soon as someone
 * shows they mean to go there (a pointer over it, focus, a touch), so the
 * click swaps pages at once. Nothing is fetched for links nobody reaches for.
 */
export function IntentLink({
  onPointerEnter,
  onFocus,
  onTouchStart,
  ...props
}: Omit<ComponentProps<typeof Link>, 'prefetch'>) {
  const [wanted, setWanted] = useState(false)
  return (
    <Link
      {...props}
      prefetch={wanted}
      onPointerEnter={(event) => {
        setWanted(true)
        onPointerEnter?.(event)
      }}
      onFocus={(event) => {
        setWanted(true)
        onFocus?.(event)
      }}
      onTouchStart={(event) => {
        setWanted(true)
        onTouchStart?.(event)
      }}
    />
  )
}

/**
 * A thin line under a link's label while its page is on the way, for the
 * rare click that beats the prefetch. It shows only after a moment, so a
 * quick swap never flashes it. Place it inside a positioned link.
 */
export function PendingHint() {
  const { pending } = useLinkStatus()
  return (
    <span
      aria-hidden="true"
      data-pending={pending || undefined}
      className="pointer-events-none absolute inset-x-3 bottom-1 h-0.5 origin-left scale-x-0 rounded-full bg-primary/70 opacity-0 transition duration-300 data-[pending]:scale-x-100 data-[pending]:opacity-100 data-[pending]:delay-150"
    />
  )
}
