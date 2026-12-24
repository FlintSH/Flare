'use client'

import { useAppearance } from '@/components/providers/appearance-context'
import { Icons } from '@/components/shared/icons'

import { cn } from '@/lib/utils'

export function InstanceBrand({
  iconClassName = 'h-6 w-6',
}: {
  iconClassName?: string
}) {
  const { brand } = useAppearance()
  const light = brand.logoLight || brand.logoDark
  const dark = brand.logoDark || brand.logoLight
  return (
    <span className="inline-flex items-center gap-2.5 min-w-0" data-flare-brand>
      {light ? (
        <>
          <img
            src={light}
            alt=""
            className={cn('object-contain shrink-0 dark:hidden', iconClassName)}
          />
          <img
            src={dark}
            alt=""
            className={cn(
              'object-contain shrink-0 hidden dark:block',
              iconClassName
            )}
          />
        </>
      ) : (
        <Icons.logo className={cn('shrink-0', iconClassName)} />
      )}
      <span className="min-w-0">
        <span className="flare-text block truncate text-lg font-medium">
          {brand.name}
        </span>
      </span>
    </span>
  )
}
