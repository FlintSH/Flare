import * as React from 'react'

import * as SheetPrimitive from '@radix-ui/react-dialog'
import { type VariantProps, cva } from 'class-variance-authority'
import { X } from 'lucide-react'

import {
  descriptionClassName,
  overlayClassName as scrimClassName,
  titleClassName,
} from '@/components/ui/dialog-styles'
import { styled } from '@/components/ui/styled'

import { cn } from '@/lib/utils'

const Sheet = SheetPrimitive.Root

const SheetTrigger = SheetPrimitive.Trigger

const sheetVariants = cva(
  'fixed z-50 gap-4 border-border bg-overlay p-6 text-popover-foreground shadow-xl shadow-black/30 dark:shadow-black/70 data-[state=closed]:duration-150 data-[state=open]:duration-200 data-[state=open]:ease-out data-[state=closed]:ease-in data-[state=open]:animate-in data-[state=closed]:animate-out',
  {
    variants: {
      side: {
        top: 'inset-x-0 top-0 border-b data-[state=closed]:slide-out-to-top data-[state=open]:slide-in-from-top',
        bottom:
          'inset-x-0 bottom-0 border-t data-[state=closed]:slide-out-to-bottom data-[state=open]:slide-in-from-bottom',
        left: 'inset-y-0 left-0 h-full w-3/4 border-r data-[state=closed]:slide-out-to-left data-[state=open]:slide-in-from-left sm:max-w-sm',
        right:
          'inset-y-0 right-0 h-full w-3/4 border-l data-[state=closed]:slide-out-to-right data-[state=open]:slide-in-from-right sm:max-w-sm',
      },
    },
    defaultVariants: {
      side: 'right',
    },
  }
)

interface SheetContentProps
  extends
    React.ComponentProps<typeof SheetPrimitive.Content>,
    VariantProps<typeof sheetVariants> {
  /** For a sheet beside the page, which keeps the page recognizable. */
  overlayClassName?: string
}

function SheetContent({
  side = 'right',
  className,
  overlayClassName,
  children,
  ...props
}: SheetContentProps) {
  return (
    <SheetPrimitive.Portal>
      <SheetPrimitive.Overlay
        data-flare-scrim=""
        className={cn(scrimClassName, overlayClassName)}
      />
      <SheetPrimitive.Content
        className={cn(sheetVariants({ side }), className)}
        {...props}
      >
        <SheetPrimitive.Close
          data-flare-control=""
          className="absolute right-3.5 top-4 inline-flex h-9 w-9 items-center justify-center rounded-lg opacity-70 transition-opacity hover:opacity-100 focus-visible:opacity-100 disabled:pointer-events-none data-[state=open]:bg-secondary"
        >
          <X className="h-4 w-4" />
          <span className="sr-only">Close</span>
        </SheetPrimitive.Close>
        {children}
      </SheetPrimitive.Content>
    </SheetPrimitive.Portal>
  )
}

export const SheetTitle = styled(
  SheetPrimitive.Title,
  cn(titleClassName, 'text-foreground')
)
export const SheetDescription = styled(
  SheetPrimitive.Description,
  descriptionClassName
)
export { Sheet, SheetTrigger, SheetContent }
