import * as React from 'react'

import * as AlertDialogPrimitive from '@radix-ui/react-alert-dialog'

import { buttonVariants } from '@/components/ui/button-variants'
import {
  DialogFooter,
  contentClassName,
  descriptionClassName,
  overlayClassName,
  titleClassName,
} from '@/components/ui/dialog-styles'
import { styled } from '@/components/ui/styled'

import { cn } from '@/lib/utils'

export const AlertDialog = AlertDialogPrimitive.Root
export const AlertDialogTrigger = AlertDialogPrimitive.Trigger
export { DialogFooter as AlertDialogFooter }

export function AlertDialogContent({
  className,
  children,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Content>) {
  return (
    <AlertDialogPrimitive.Portal>
      <AlertDialogPrimitive.Overlay
        data-flare-scrim=""
        className={overlayClassName}
      />

      <AlertDialogPrimitive.Content
        className={cn(contentClassName, className)}
        {...props}
      >
        <div className="relative z-10 min-w-0 space-y-5">{children}</div>
      </AlertDialogPrimitive.Content>
    </AlertDialogPrimitive.Portal>
  )
}

export const AlertDialogHeader = styled(
  'div',
  'flex flex-col space-y-2 text-left'
)
export const AlertDialogTitle = styled(
  AlertDialogPrimitive.Title,
  titleClassName
)
export const AlertDialogDescription = styled(
  AlertDialogPrimitive.Description,
  descriptionClassName
)
export const AlertDialogAction = styled(
  AlertDialogPrimitive.Action,
  buttonVariants()
)
export const AlertDialogCancel = styled(
  AlertDialogPrimitive.Cancel,
  buttonVariants({ variant: 'outline' })
)
