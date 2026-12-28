import * as React from 'react'

import { styled } from '@/components/ui/styled'

import { cn } from '@/lib/utils'

const Card = styled(
  'div',
  'rounded-2xl border border-border/60 bg-panel text-card-foreground shadow-sm'
)

const CardHeader = styled('div', 'flex flex-col space-y-1.5 p-4 sm:p-6')

export const cardTitleClassName =
  'text-lg font-semibold leading-snug tracking-tight text-balance'

function CardTitle({
  as: Heading = 'h3',
  className,
  ...props
}: React.ComponentProps<'h3'> & { as?: 'h2' | 'h3' }) {
  return <Heading className={cn(cardTitleClassName, className)} {...props} />
}

const CardDescription = styled(
  'div',
  'max-w-prose text-pretty text-sm leading-relaxed text-muted-foreground'
)

const CardContent = styled('div', 'p-4 pt-0 sm:p-6 sm:pt-0')

export { Card, CardHeader, CardTitle, CardDescription, CardContent }
