// @vitest-environment jsdom
import { createElement, useState } from 'react'

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'

import { useReturnFocus } from '@/hooks/use-return-focus'

afterEach(cleanup)

/** A field that closes before the save behind it is over. */
function Field({ saving }: { saving: boolean }) {
  const [open, setOpen] = useState(true)
  const [button, returnFocus] = useReturnFocus(!saving)
  if (!open) {
    return createElement('button', { ref: button, disabled: saving }, 'Change')
  }
  const close = () => {
    setOpen(false)
    returnFocus()
  }
  return createElement('input', { onBlur: close })
}

it('focuses the button once it is drawn and enabled, and only once', () => {
  const view = render(createElement(Field, { saving: true }))
  fireEvent.blur(screen.getByRole('textbox'))
  const button = screen.getByRole('button')
  expect(document.activeElement).toBe(document.body)

  view.rerender(createElement(Field, { saving: false }))
  expect(document.activeElement).toBe(button)

  // A later save leaves the focus where the person has put it.
  button.blur()
  view.rerender(createElement(Field, { saving: true }))
  view.rerender(createElement(Field, { saving: false }))
  expect(document.activeElement).toBe(document.body)
})
