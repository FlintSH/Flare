import { type ReactNode, useSyncExternalStore } from 'react'

import type { ToastActionElement, ToastProps } from '@/components/ui/toast'

type Toast = ToastProps & {
  title?: ReactNode
  description?: ReactNode
  action?: ToastActionElement
}

// One notification shows at a time: a new one takes the last one's place.
let current: (Toast & { id: string }) | null = null
let shown = 0
const listeners = new Set<() => void>()

function show(next: typeof current) {
  current = next
  for (const listener of listeners) listener()
}

export function toast(props: Toast) {
  const id = String(++shown)
  show({
    ...props,
    id,
    open: true,
    onOpenChange: (open) => {
      if (!open && current?.id === id) dismissToast()
    },
  })
}

/** Closes the notification, such as an Undo that no longer applies. */
export function dismissToast() {
  if (current) show({ ...current, open: false })
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** The notification to draw, for the Toaster. */
export const useCurrentToast = () =>
  useSyncExternalStore(subscribe, () => current)
