import type { ReactNode, Ref } from 'react'

import { cn } from '@/lib/utils'

/** A translucent panel on the page background, as used by page sections. */
export const pagePanelClassName =
  'rounded-2xl border border-border/60 bg-panel p-4 sm:p-6 shadow-sm'

/** The title block each dashboard page starts with. */
export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  className,
  headingRef,
  actionsBesideTitle = false,
  toolbar,
}: {
  eyebrow?: ReactNode
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  className?: string
  /** Focus target after in-page navigation; makes the heading focusable. */
  headingRef?: Ref<HTMLHeadingElement>
  /**
   * Keep small actions on the title's line at every width (the library's
   * select, count and refresh), instead of beside the whole block. This is
   * the compact header used inside a panel.
   */
  actionsBesideTitle?: boolean
  /**
   * The compact header's controls for what's under it (the library's search
   * and order): between the title and the actions on wide screens, on a line
   * of their own below them on narrower ones.
   */
  toolbar?: ReactNode
}) {
  const heading = (
    <h1
      ref={headingRef}
      tabIndex={headingRef ? -1 : undefined}
      className="text-balance text-2xl font-semibold tracking-tight outline-none sm:text-3xl"
    >
      {title}
    </h1>
  )
  const eyebrowLine = eyebrow && (
    <p className="mb-2 text-xs font-semibold uppercase tracking-[0.1em] text-muted-foreground">
      {eyebrow}
    </p>
  )
  const descriptionLine = description && (
    <p className="mt-2 max-w-prose text-pretty text-sm leading-relaxed text-muted-foreground">
      {description}
    </p>
  )
  const actionGroup = actions && (
    <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>
  )

  // Inside a panel (the library), the header is the compact form: a smaller
  // title and a tighter description, so the first row of files stays in view.
  if (actionsBesideTitle)
    return (
      <header className={cn('border-b border-border/60 pb-5', className)}>
        {eyebrowLine}
        <div
          className={cn(
            'flex flex-wrap items-center justify-between gap-x-5 gap-y-3',
            // Controls can grow by a line; the title stays on their first.
            toolbar && 'lg:flex-nowrap lg:items-start'
          )}
        >
          <h1
            ref={headingRef}
            tabIndex={headingRef ? -1 : undefined}
            className={cn(
              'text-balance text-2xl font-semibold tracking-tight outline-none',
              toolbar && 'lg:flex lg:h-11 lg:shrink-0 lg:items-center'
            )}
          >
            {title}
          </h1>
          {/* Beside a toolbar the actions come before it on narrow screens
              and after it on wide ones. Tab order follows the markup, so
              they're in the markup at both places, and one is hidden. */}
          {toolbar && actions && (
            <div className="flex shrink-0 flex-wrap items-center gap-2 lg:hidden">
              {actions}
            </div>
          )}
          {toolbar && (
            <div className="w-full min-w-0 lg:w-auto lg:flex-1">{toolbar}</div>
          )}
          {actions && (
            <div
              className={cn(
                'shrink-0 flex-wrap items-center gap-2',
                toolbar ? 'hidden lg:flex lg:h-11 lg:flex-nowrap' : 'flex'
              )}
            >
              {actions}
            </div>
          )}
        </div>
        {description && (
          <p className="mt-2 max-w-prose text-pretty text-sm leading-relaxed text-muted-foreground">
            {description}
          </p>
        )}
      </header>
    )

  return (
    <header
      className={cn(
        'flex flex-wrap items-start justify-between gap-5 border-b border-border/60 pb-5',
        className
      )}
    >
      <div className="min-w-0 max-w-3xl">
        {eyebrowLine}
        {heading}
        {descriptionLine}
      </div>
      {actionGroup}
    </header>
  )
}
