import * as React from 'react'

import { type VariantProps, cva } from 'class-variance-authority'

import { cn } from '@/lib/utils'

// One callout for messages in forms, pages and dialogs. The text stays in the
// foreground colour; the tone comes from the tint, border and icon.
const alertVariants = cva(
  'relative w-full rounded-xl border px-4 py-3 text-sm leading-relaxed text-foreground [&>svg]:absolute [&>svg]:left-4 [&>svg]:top-[0.875rem] [&>svg]:h-4 [&>svg]:w-4 [&>svg~*]:pl-7',
  {
    variants: {
      variant: {
        default: 'border-border bg-muted/30 [&>svg]:text-muted-foreground',
        destructive: 'border-danger/30 bg-danger/10 [&>svg]:text-danger',
        warning: 'border-warning/30 bg-warning/10 [&>svg]:text-warning',
        success: 'border-success/30 bg-success/10 [&>svg]:text-success',
        info: 'border-border bg-muted/30 [&>svg]:text-info',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  }
)

function Alert({
  className,
  variant,
  ...props
}: React.ComponentProps<'div'> & VariantProps<typeof alertVariants>) {
  return (
    <div
      role="alert"
      className={cn(alertVariants({ variant }), className)}
      {...props}
    />
  )
}

function AlertTitle({ className, ...props }: React.ComponentProps<'p'>) {
  return (
    <p
      className={cn(
        'mb-1 font-semibold leading-5 [overflow-wrap:anywhere]',
        className
      )}
      {...props}
    />
  )
}

function AlertDescription({
  className,
  ...props
}: React.ComponentProps<'div'>) {
  return (
    <div
      className={cn(
        'text-pretty text-sm leading-relaxed [overflow-wrap:anywhere]',
        className
      )}
      {...props}
    />
  )
}

export { Alert, AlertTitle, AlertDescription }
