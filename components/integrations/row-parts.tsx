'use client'

import { type ButtonHTMLAttributes, type ReactNode, forwardRef } from 'react'

import { ChevronRight } from 'lucide-react'

import { type MetaItem, MetaLine } from '@/components/shared/meta-line'

import { cn } from '@/lib/utils'

/** One entry in a card's list: an inset, like every row on the profile tabs. */
export const rowClassName = 'min-w-0 rounded-xl border bg-muted/30'

/** A row's name with its status after it, then what it is on one line. */
export function RowText({
  name,
  badge,
  meta,
  uploads,
  muted = false,
}: {
  name: string
  /** A status badge; it follows the name on its line. */
  badge?: ReactNode
  meta: MetaItem[]
  /** What its uploads get, in one line, for a row that uploads. */
  uploads?: string
  /** A row that no longer works. */
  muted?: boolean
}) {
  return (
    <span className="block min-w-0 flex-1">
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span
          className={cn(
            'min-w-0 break-words text-sm font-semibold',
            muted && 'text-muted-foreground'
          )}
        >
          {name}
        </span>
        {badge}
      </span>
      {meta.length > 0 && (
        <MetaLine
          className="mt-1 text-xs tabular-nums text-muted-foreground"
          items={meta}
        />
      )}
      {uploads && (
        // Named, so "Never expires" here reads as the files and not the
        // connection, whose own expiry is on the line above.
        <span className="mt-1 block text-pretty text-xs text-muted-foreground">
          Uploads: {uploads}
        </span>
      )}
    </span>
  )
}

/**
 * A row that opens for editing: the whole row is the button. Give it to a
 * `DialogTrigger asChild`, so focus returns to the row when its dialog closes.
 */
export const RowButton = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement>
>(function RowButton({ className, children, ...props }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      data-flare-control=""
      className={cn(
        'flex w-full items-center gap-3 rounded-xl p-4 text-left transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none',
        className
      )}
      {...props}
    >
      {children}
      <ChevronRight
        className="h-4 w-4 shrink-0 text-muted-foreground"
        aria-hidden="true"
      />
    </button>
  )
})
