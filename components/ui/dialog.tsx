import * as React from 'react'

import * as DialogPrimitive from '@radix-ui/react-dialog'
import { X } from 'lucide-react'

import {
  DialogFooter,
  contentClassName,
  descriptionClassName,
  overlayClassName,
  titleClassName,
} from '@/components/ui/dialog-styles'
import { styled } from '@/components/ui/styled'

import { cn } from '@/lib/utils'

export const Dialog = DialogPrimitive.Root
export const DialogTrigger = DialogPrimitive.Trigger
export const DialogClose = DialogPrimitive.Close
export { DialogFooter }

export function DialogContent({
  className,
  children,
  showCloseButton = true,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean
}) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay
        data-flare-scrim=""
        className={overlayClassName}
      />

      <DialogPrimitive.Content
        className={cn(contentClassName, className)}
        {...props}
      >
        <div className="relative z-10 min-w-0 space-y-5">{children}</div>
        {showCloseButton && (
          <DialogPrimitive.Close
            data-flare-control=""
            className="absolute right-2.5 top-3 inline-flex h-9 w-9 items-center justify-center rounded-lg sm:right-3.5 sm:top-4 opacity-70 transition-opacity hover:opacity-100 focus-visible:opacity-100 disabled:pointer-events-none data-[state=open]:bg-accent data-[state=open]:text-muted-foreground z-20"
          >
            <X className="h-4 w-4" />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  )
}

export const DialogHeader = styled(
  'div',
  'flex flex-col space-y-2 pr-8 text-left'
)
export const DialogTitle = styled(DialogPrimitive.Title, titleClassName)
export const DialogDescription = styled(
  DialogPrimitive.Description,
  descriptionClassName
)
