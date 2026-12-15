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
  const attempt = () => {
    const free =
      !document.activeElement || document.activeElement === document.body
    const control = bar?.isConnected
      ? (bar.querySelector<HTMLElement>(
          `button[data-action="${action}"]:not(:disabled)`
        ) ??
        bar.querySelector<HTMLElement>(
          'input:not(:disabled), button:not(:disabled):not([aria-expanded])'
        ))
      : null
    if (free && control) control.focus({ preventScroll: true })
    if (performance.now() - started < 600) requestAnimationFrame(attempt)
  }
  requestAnimationFrame(attempt)
}
