/**
 * Menus that open from the bar, aligned to their button's end. The offset is
 * the bar's padding below an h-9 control (14px) plus a 6px gap, so the menu
 * opens just below the bar's edge.
 */
export const barMenuProps = {
  align: 'end',
  sideOffset: 20,
  loop: true,
  className: 'w-64 p-1.5',
  // Closing hands focus back to the button, which shows its focus ring even
  // after a mouse choice. Keep that for keyboard use only (data-input comes
  // from components/providers/input-modality.tsx).
  onCloseAutoFocus: (event: Event) => {
    if (document.documentElement.dataset.input === 'pointer')
      event.preventDefault()
  },
} as const

export const barMenuItemClassName =
  'cursor-pointer gap-3 rounded-lg px-2.5 py-2'
