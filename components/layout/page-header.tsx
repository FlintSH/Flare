import type { ReactNode, Ref } from 'react'

import { Horizon } from '@/components/layout/horizon'

import { cn } from '@/lib/utils'

export const pagePanelClassName =
  'rounded-lg border border-border bg-panel p-4 sm:p-6 shadow-sm'

/** One horizon across the workspace, with room for each page's own controls. */
export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  className,
  headingRef,
  toolbar,
}: {
  eyebrow?: ReactNode
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  className?: string
  /** Focus target after in-page navigation. */
  headingRef?: Ref<HTMLHeadingElement>
  /** On wide screens the library actions follow the search and sort controls. */
  toolbar?: ReactNode
}) {
  return (
    <header
      className={cn(
        toolbar &&
          'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 lg:items-start',
        className
      )}
    >
      <div
        className={cn(
          'flex min-h-[4.75rem] flex-wrap items-center justify-between gap-x-3 border-border sm:min-h-24',
          toolbar ? 'lg:col-span-2 lg:border-b' : 'border-b'
        )}
      >
        <div className="min-w-0 max-w-3xl py-4">
          {eyebrow && (
            <p className="mb-1 font-mono text-xs uppercase tracking-widest text-primary">
              {eyebrow}
            </p>
          )}
          <h1
            ref={headingRef}
            tabIndex={headingRef ? -1 : undefined}
            className="flare-title text-2xl leading-tight outline-none min-[360px]:text-[1.875rem] sm:text-[2.5rem]"
          >
            {title}
          </h1>
          {description && (
            <p className="mt-2 max-w-3xl text-pretty text-sm leading-relaxed text-muted-foreground sm:text-base">
              {description}
            </p>
          )}
        </div>
        <div
          className={cn(
            'relative min-w-0 flex-1 self-stretch overflow-hidden [mask-image:linear-gradient(to_right,transparent,black_25%)]',
            actions && 'hidden lg:block',
            description && 'lg:hidden xl:block'
          )}
        >
          <Horizon className="absolute bottom-0 right-0 h-16 max-w-none max-sm:-right-14 sm:h-[5.5rem]" />
        </div>
        {actions && !toolbar && (
          <div className="flex flex-wrap items-center gap-2 py-2">
            {actions}
          </div>
        )}
      </div>
      {toolbar && (
        <div className="col-span-2 min-w-0 border-t border-border pt-4 sm:pt-5 lg:col-span-1 lg:border-0">
          {toolbar}
        </div>
      )}
      {toolbar && actions && (
        <div className="col-start-2 row-start-1 flex h-11 items-center gap-1 min-[360px]:gap-2 lg:row-start-2 lg:mt-5">
          {actions}
        </div>
      )}
    </header>
  )
}
