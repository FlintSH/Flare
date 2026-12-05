import * as React from 'react'

import { type VariantProps } from 'class-variance-authority'

import { cn } from '@/lib/utils'

import { badgeVariants } from './badge-variants'

function Badge({
  className,
  variant,
  ...props
}: React.HTMLAttributes<HTMLSpanElement> & VariantProps<typeof badgeVariants>) {
  return (
    <span className={cn(badgeVariants({ variant }), className)} {...props} />
  )
}

export { Badge }
