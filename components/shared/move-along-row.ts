import type { KeyboardEvent } from 'react'

/** Left and Right move along menu choices that sit side by side. */
export function moveAlongRow(event: KeyboardEvent<HTMLElement>) {
  const step =
    event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
  if (!step) return
  const choices = [
    ...event.currentTarget.querySelectorAll<HTMLElement>(
      '[role="menuitemradio"]'
    ),
  ]
  const next = choices[choices.indexOf(event.target as HTMLElement) + step]
  if (!next) return
  event.preventDefault()
  next.focus()
}
