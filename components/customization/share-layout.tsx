import Link from '@/lib/router/link'
import { cn } from '@/lib/utils'

import { InstanceBrand } from './instance-brand'

/**
 * The column shared by public pages: share pages, shared folders, password
 * prompts and the not-found page. It matches the dashboard's content column,
 * so headers, content and the footer share edges at every width.
 */
export const publicColumnClassName = 'mx-auto w-full min-w-0 max-w-7xl px-4'

/** The chip around the instance brand. */
export const publicChipClassName =
  'inline-flex h-10 min-w-0 max-w-full items-center rounded-full border border-border/60 bg-panel px-3 shadow-sm sm:px-4'

/** The brand chip at the start of the row. */
export function PublicHeader() {
  return (
    <header className="relative z-20 pt-4 sm:pt-6">
      <div
        className={cn(
          publicColumnClassName,
          'flex items-center justify-between gap-2 sm:gap-4'
        )}
      >
        <Link
          href="/dashboard"
          className={cn(
            publicChipClassName,
            // The flame carries a little space on its left, so the chip's
            // left padding is smaller to centre it optically.
            'max-w-[50%] shrink-0 pl-2.5 pr-3.5 transition-colors hover:bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background sm:pl-3.5 sm:pr-[1.125rem]'
          )}
        >
          <InstanceBrand />
        </Link>
      </div>
    </header>
  )
}
