'use client'

import * as React from 'react'

import * as PopoverPrimitive from '@radix-ui/react-popover'

import { cn } from '@/lib/utils'

const Popover = PopoverPrimitive.Root

const PopoverTrigger = PopoverPrimitive.Trigger

const PopoverAnchor = PopoverPrimitive.Anchor

/** A dialog or sheet, and not another popover, which has the same role. */
const DIALOG = '[role="dialog"]:not([data-side]), [role="alertdialog"]'

const PopoverContent = React.forwardRef<
  React.ElementRef<typeof PopoverPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof PopoverPrimitive.Content> & {
    /**
     * For a popover that can open inside a dialog or sheet: it is rendered
     * inside that one, where its lists scroll by wheel and touch. A dialog
     * stops scrolling everywhere outside itself, which is where a popover is
     * rendered otherwise. On a page it changes nothing.
     */
    inDialog?: boolean
  }
>(
  (
    {
      className,
      align = 'center',
      sideOffset = 4,
      collisionPadding = 16,
      inDialog = false,
      ...props
    },
    ref
  ) => {
    const [dialog, setDialog] = React.useState<Element | null>(null)
    // Where the popover is used, which is inside the dialog when there is one.
    const mark = React.useCallback((marker: HTMLElement | null) => {
      setDialog(marker?.closest(DIALOG) ?? null)
    }, [])
    return (
      <>
        {inDialog && <span hidden ref={mark} />}
        <PopoverPrimitive.Portal container={dialog}>
          <PopoverPrimitive.Content
            ref={ref}
            align={align}
            sideOffset={sideOffset}
            collisionPadding={collisionPadding}
            // A dialog moves as it opens, and takes the popover with it:
            // the position is kept up with the trigger, frame by frame.
            updatePositionStrategy={dialog ? 'always' : 'optimized'}
            className={cn(
              'z-50 w-72 rounded-xl border border-border bg-overlay text-popover-foreground shadow-lg shadow-black/20 dark:shadow-black/60 p-4 outline-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2',
              className
            )}
            {...props}
          />
        </PopoverPrimitive.Portal>
      </>
    )
  }
)
PopoverContent.displayName = PopoverPrimitive.Content.displayName

export { Popover, PopoverTrigger, PopoverContent, PopoverAnchor }
