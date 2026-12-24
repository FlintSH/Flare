import { useEffect, useRef } from 'react'

/**
 * Gives focus back to a button once what it opened has closed. After a save
 * the button is drawn disabled first and can't take focus, so this waits
 * until it is `enabled`.
 */
export function useReturnFocus(enabled: boolean) {
  const button = useRef<HTMLButtonElement>(null)
  const wanted = useRef(false)
  // After every render: the button may be drawn in one and enabled in another.
  useEffect(() => {
    if (!wanted.current || !enabled || !button.current) return
    wanted.current = false
    button.current.focus()
  })
  const returnFocus = () => {
    wanted.current = true
  }
  return [button, returnFocus] as const
}
