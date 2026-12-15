import type { BatchAction } from '@/components/dashboard/file-card/actions'

/**
 * A selection action's dialog closed: the keys go back to the bar's button
 * for that action or, when nothing is selected any more and it is disabled,
 * to the bar's first control that can take them, rather than to the page.
 * Waits for the dialog to leave, gives way to whatever took the focus
 * meanwhile, and chooses again if the control it chose is disabled by the
 * library reloading.
 */
export function returnToSelectionBar(
  bar: HTMLElement | null,
  action: BatchAction
) {
  const started = performance.now()
  let restored: Element | null = null
  const attempt = () => {
    // Once focus has moved on, an earlier dialog must not reclaim it
    // when the next one closes. Only retry if a reload disabled our target.
    if (
      restored &&
      !restored.matches(':disabled') &&
      document.activeElement !== restored
    )
      return
    const free =
      !document.activeElement || document.activeElement === document.body
    if (free && bar?.isConnected) {
      const trigger = bar.querySelector<HTMLElement>(
        `button[data-action="${action}"]:not(:disabled)`
      )
      trigger?.focus({ preventScroll: true })
      // A desktop dialog may close on a phone-sized layout where its
      // trigger is folded away. Return to Actions in that case.
      if (trigger && document.activeElement !== trigger)
        bar
          .querySelector<HTMLElement>('button[aria-expanded="false"]')
          ?.focus({ preventScroll: true })
      if (!document.activeElement || document.activeElement === document.body)
        bar
          .querySelector<HTMLElement>(
            'input:not(:disabled), button:not(:disabled):not([aria-expanded])'
          )
          ?.focus({ preventScroll: true })
      if (document.activeElement !== document.body)
        restored = document.activeElement
    }
    if (performance.now() - started < 600) requestAnimationFrame(attempt)
  }
  requestAnimationFrame(attempt)
}
