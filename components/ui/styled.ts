import { type ComponentProps, type ElementType, createElement } from 'react'

import { cn } from '@/lib/utils'

/** Add base classes without changing the element, its props or its ref. */
export function styled<T extends ElementType>(element: T, base: string) {
  return function Styled({ className, ...props }: ComponentProps<T>) {
    return createElement(element, { className: cn(base, className), ...props })
  }
}
