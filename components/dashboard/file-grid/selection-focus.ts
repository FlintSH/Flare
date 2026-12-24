import { type RefObject, useEffect, useState } from 'react'

import type { BatchAction } from '@/components/dashboard/file-card/actions'

/** Hands the keys back to the bar's button for an action whose dialog closed. */
export function useReturnToSelectionBar(bar: RefObject<HTMLElement | null>) {
  const [closed, setClosed] = useState<{ action: BatchAction }>()
  // In an effect: by then the dialog is gone and no longer holds the focus.
  useEffect(() => {
    if (!closed || document.activeElement !== document.body) return
    const focus = (selector: string) =>
      bar.current
        ?.querySelector<HTMLElement>(selector)
        ?.focus({ preventScroll: true })
    focus(`[data-action="${closed.action}"]`)
    // A phone-sized bar may have folded that button away.
    if (document.activeElement === document.body) focus('[aria-expanded]')
  }, [bar, closed])
  return (action: BatchAction) => setClosed({ action })
}
