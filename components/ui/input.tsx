import * as React from 'react'

import { cn } from '@/lib/utils'

function Input({ className, type, ...props }: React.ComponentProps<'input'>) {
  return (
    <input
      type={type}
      // Addresses aren't prose: no spell-check squiggles under them.
      spellCheck={type === 'email' || type === 'url' ? false : props.spellCheck}
      className={cn(
        'flex h-9 w-full rounded-md border border-control bg-transparent px-3 py-1 text-base shadow-sm transition-colors file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-danger aria-[invalid=true]:focus-visible:outline-danger md:text-sm',
        className
      )}
      data-flare-control=""
      {...props}
    />
  )
}

export { Input }
