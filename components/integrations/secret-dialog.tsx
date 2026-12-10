'use client'

import { type ReactNode, useEffect, useRef, useState } from 'react'

import { formDialogClassName } from '@/components/shared/form-styles'
import { Dialog, DialogContent } from '@/components/ui/dialog'

import { cn } from '@/lib/utils'

/** What closing a dialog now would lose, as the form inside it says. */
export type CloseGuard = {
  /** The form holds changes that are not saved. */
  unsaved?: boolean
  /** Escape goes back a step: from a confirmation to the form it came from. */
  back?: () => void
}

/** What a form inside a `SecretDialog` works with. */
export type DialogState = {
  /** A command is running; the dialog stays open until it ends. */
  busy: boolean
  onBusyChange: (busy: boolean) => void
  /** A secret is now on screen. */
  onSecret: () => void
  /** What closing would lose now. Forms say so with `useCloseGuard`. */
  onGuardChange: (guard: CloseGuard) => void
  close: () => void
  /**
   * Closes after the row that opened the dialog was deleted: `focus` takes
   * the focus the row would have got back.
   */
  closeTo: (focus: () => void) => void
}

/**
 * Tells the dialog around a form what closing it now would lose. With
 * `unsaved`, Escape and a click outside leave the dialog open; with `back`,
 * Escape goes back a step. Cancel and the X always close.
 */
export function useCloseGuard(
  { onGuardChange }: Pick<DialogState, 'onGuardChange'>,
  { unsaved = false, back }: CloseGuard
) {
  // After every render: `back` is the form's latest, and the dialog only
  // reads the guard when something tries to close it.
  useEffect(() => onGuardChange({ unsaved, back }))
}

/**
 * A form dialog that can end on a secret shown once. It does not close while
 * a command runs. Escape and a click outside close a form nobody changed,
 * and nothing more: with unsaved changes they do nothing, and once a secret
 * shows only the step's own button closes it.
 *
 * Its top edge stays where it is while what it holds grows or shrinks.
 *
 * `trigger` holds the `DialogTrigger` that opens it, so focus returns there
 * when the dialog closes, however it was opened. `children` is mounted with
 * the dialog, so every opening starts over.
 */
export function SecretDialog({
  open,
  onOpenChange,
  trigger,
  className,
  described = true,
  onOpenAutoFocus,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  trigger: ReactNode
  className?: string
  /** False for a dialog that opens on a title alone, with no line under it. */
  described?: boolean
  /** Where focus goes when the dialog opens, when not its first control. */
  onOpenAutoFocus?: (event: Event) => void
  children: (dialog: DialogState) => ReactNode
}) {
  const [busy, setBusy] = useState(false)
  const [holdsSecret, setHoldsSecret] = useState(false)
  // Both are read when the dialog is asked to close, never to draw it.
  const guard = useRef<CloseGuard>({})
  const focusAfter = useRef<(() => void) | null>(null)

  function close() {
    setHoldsSecret(false)
    guard.current = {}
    onOpenChange(false)
  }
  const dialog: DialogState = {
    busy,
    onBusyChange: setBusy,
    onSecret: () => setHoldsSecret(true),
    onGuardChange: (next) => {
      guard.current = next
    },
    close,
    closeTo: (focus) => {
      focusAfter.current = focus
      close()
    },
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return
        if (next) onOpenChange(true)
        else close()
      }}
    >
      {trigger}
      <DialogContent
        showCloseButton={!busy && !holdsSecret}
        className={cn(formDialogClassName, pinnedTopClassName, className)}
        {...(!described && { 'aria-describedby': undefined })}
        onEscapeKeyDown={(event) => {
          if (busy) {
            event.preventDefault()
            return
          }
          const { unsaved, back } = guard.current
          if (holdsSecret || unsaved || back) event.preventDefault()
          if (!holdsSecret) back?.()
        }}
        onInteractOutside={(event) => {
          const { unsaved, back } = guard.current
          if (busy || holdsSecret || unsaved || back) event.preventDefault()
        }}
        onOpenAutoFocus={onOpenAutoFocus}
        onCloseAutoFocus={(event) => {
          const focus = focusAfter.current
          if (!focus) return
          focusAfter.current = null
          event.preventDefault()
          focus()
        }}
      >
        <DialogForm dialog={dialog}>{children}</DialogForm>
      </DialogContent>
    </Dialog>
  )
}

/**
 * The form, given its dialog. A component of its own: what the dialog hands
 * over reaches the form as props do, to be called from its handlers and
 * effects.
 */
function DialogForm({
  dialog,
  children,
}: {
  dialog: DialogState
  children: (dialog: DialogState) => ReactNode
}) {
  return children(dialog)
}

/**
 * Hangs the dialog from a fixed top edge instead of centring it, so its
 * title and fields stay put while a choice inside makes it taller or
 * shorter. It can still grow to 1rem from the bottom of the screen.
 */
const pinnedTopClassName =
  'mb-auto mt-[var(--dialog-top)] max-h-[calc(100dvh-var(--dialog-top)-1rem)] [--dialog-top:1rem] sm:[--dialog-top:min(4.5rem,8dvh)]'
