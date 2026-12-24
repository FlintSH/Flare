import {
  publicChipClassName,
  publicColumnClassName,
} from '@/components/shared/public-classes'

import Link from '@/lib/router/link'
import { cn } from '@/lib/utils'

import { InstanceBrand } from './instance-brand'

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
