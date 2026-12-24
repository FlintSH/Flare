// @vitest-environment jsdom
import { createElement } from 'react'

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { ConfirmDialog } from '@/components/shared/confirm-dialog'

afterEach(cleanup)

function show(busy?: boolean) {
  const onOpenChange = vi.fn()
  const onConfirm = vi.fn()
  render(
    createElement(ConfirmDialog, {
      open: true,
      onOpenChange,
      title: 'Delete it?',
      description: 'It is gone for good.',
      confirmLabel: 'Delete',
      busy,
      onConfirm,
    })
  )
  return { onOpenChange, onConfirm }
}
const button = (name: string) => screen.getByRole('button', { name })

it('closes with the answer when nothing has to finish', () => {
  const { onOpenChange, onConfirm } = show()
  fireEvent.click(button('Delete'))
  expect(onConfirm).toHaveBeenCalledOnce()
  expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false)
})

it('leaves closing to its owner when the answer starts work', () => {
  const { onOpenChange, onConfirm } = show(false)
  fireEvent.click(button('Delete'))
  expect(onConfirm).toHaveBeenCalledOnce()
  expect(onOpenChange).not.toHaveBeenCalled()
})

it('cannot be answered or closed while the work runs', () => {
  const { onOpenChange, onConfirm } = show(true)
  fireEvent.click(button('Delete'))
  fireEvent.click(button('Cancel'))
  fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' })
  expect(onConfirm).not.toHaveBeenCalled()
  expect(onOpenChange).not.toHaveBeenCalled()
})
