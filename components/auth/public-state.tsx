import type { ReactNode } from 'react'

import { AuthCard } from '@/components/auth/auth-shell'
import { PublicHeader } from '@/components/customization/share-layout'
import { DynamicBackground } from '@/components/layout/dynamic-background'
import { publicColumnClassName } from '@/components/shared/public-classes'

import { cn } from '@/lib/utils'

/**
 * A public page with one card: not found and errors. It shares the card with
 * the sign-in pages.
 */
export function PublicState({
  title,
  description,
  children,
  footer,
}: {
  title: string
  description: string
  children: ReactNode
  footer?: ReactNode
}) {
  return (
    <div className="relative isolate flex min-h-dvh flex-col">
      <DynamicBackground />
      <PublicHeader />
      {/* The footer brings its own space above it. */}
      <main
        className={cn(
          'relative z-10 flex flex-1 flex-col pt-5 sm:pt-6',
          !footer && 'pb-5 sm:pb-6'
        )}
      >
        <div className={cn(publicColumnClassName, 'flex flex-1 flex-col')}>
          <div className="flex flex-1 items-center justify-center">
            <AuthCard
              titleId="public-state-title"
              title={title}
              description={description}
            >
              {children}
            </AuthCard>
          </div>
        </div>
      </main>
      {footer}
    </div>
  )
}
