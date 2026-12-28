import { useSyncExternalStore } from 'react'

import { createPortal } from 'react-dom'

import {
  Toast,
  ToastClose,
  ToastDescription,
  ToastProvider,
  ToastTitle,
  ToastViewport,
} from '@/components/ui/toast'

import { cn } from '@/lib/utils'

import { useCurrentToast } from '@/hooks/use-toast'

// A sheet can cover the whole screen. Put the one notification inside
// its focus scope, between the scrolling content and the fixed actions.
// As one sheet replaces another, the last mounted slot takes precedence.
const slots = new Set<HTMLDivElement>()
const listeners = new Set<() => void>()

function subscribe(notify: () => void) {
  listeners.add(notify)
  return () => void listeners.delete(notify)
}

function registerSlot(node: HTMLDivElement | null) {
  if (!node) return
  slots.add(node)
  for (const notify of listeners) notify()
  return () => {
    slots.delete(node)
    for (const notify of listeners) notify()
  }
}

export function ToastSlot() {
  return <div ref={registerSlot} className="shrink-0 overflow-hidden" />
}

export function Toaster() {
  const slot = useSyncExternalStore(subscribe, () => [...slots].at(-1))
  const current = useCurrentToast()
  const { id, title, description, action, className, ...props } = current ?? {}

  return (
    // Radix keeps the pause flag on the provider. Dismissing a focused
    // notification must not leave the next one's timer paused.
    <ToastProvider key={id}>
      {current && (
        <Toast
          data-brief={!description && !action ? '' : undefined}
          className={cn(
            slot && 'rounded-none border-x-0 border-b-0 pl-5 shadow-none',
            className
          )}
          {...props}
        >
          <div className="grid min-w-0 flex-1 gap-1 [overflow-wrap:anywhere]">
            {title && <ToastTitle>{title}</ToastTitle>}
            {description && <ToastDescription>{description}</ToastDescription>}
            {action && <div className="mt-2">{action}</div>}
          </div>
          <ToastClose />
        </Toast>
      )}
      {slot ? (
        createPortal(
          <ToastViewport className="static max-h-[35dvh] overflow-y-auto p-0 md:max-w-none" />,
          slot
        )
      ) : (
        <ToastViewport data-page-notifications="" />
      )}
    </ToastProvider>
  )
}
