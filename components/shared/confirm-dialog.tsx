import type { ReactElement, ReactNode } from 'react'

import { Loader2 } from 'lucide-react'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { buttonVariants } from '@/components/ui/button-variants'

import { cn } from '@/lib/utils'

/** Asks before something happens, opened by its `trigger` or by `open`. */
export function ConfirmDialog({
  trigger,
  open,
  onOpenChange,
  title,
  description,
  children,
  confirmLabel,
  cancelLabel = 'Cancel',
  destructive,
  disabled,
  busy,
  error,
  onConfirm,
  onCloseAutoFocus,
}: {
  trigger?: ReactElement
  open?: boolean
  onOpenChange?: (open: boolean) => void
  title: string
  description: ReactNode
  /** Between the description and the buttons. */
  children?: ReactNode
  confirmLabel: string
  cancelLabel?: string
  destructive?: boolean
  disabled?: boolean
  /**
   * Whether the confirmed work is running. A dialog given this stays open
   * after the answer until its owner closes it. Without it, the answer
   * closes the dialog.
   */
  busy?: boolean
  error?: string
  onConfirm: () => void
  onCloseAutoFocus?: (event: Event) => void
}) {
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => !busy && onOpenChange?.(next)}
    >
      {trigger && <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>}
      <AlertDialogContent
        // The buttons stay on screen while it fades out: a second click then
        // would answer again. Important, because inside another dialog Radix
        // turns pointer events on in the style attribute.
        className="data-[state=closed]:!pointer-events-none"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <AlertDialogHeader>
          <AlertDialogTitle className="break-words">{title}</AlertDialogTitle>
          <AlertDialogDescription className="break-words">
            {description}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {children}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel data-flare-control="" disabled={busy}>
            {cancelLabel}
          </AlertDialogCancel>
          <AlertDialogAction
            data-flare-control=""
            className={cn(
              destructive && [
                buttonVariants({ variant: 'destructive' }),
                'hover:bg-destructive-fill',
              ]
            )}
            disabled={disabled || busy}
            onClick={(event) => {
              if (busy !== undefined) event.preventDefault()
              onConfirm()
            }}
          >
            {busy && <Loader2 className="animate-spin" />}
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
