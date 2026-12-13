import type { ReactNode } from 'react'

import Link from 'next/link'

import { InstanceBrand } from '@/components/customization/instance-brand'
import { DynamicBackground } from '@/components/layout/dynamic-background'
import { Horizon } from '@/components/layout/horizon'

/** The one link style on sign-in cards and public prompts. */
export const authLinkClassName =
  'rounded-sm font-medium text-primary underline decoration-primary/50 underline-offset-4 transition-colors hover:text-primary hover:decoration-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background'

/** The centred closing line of a card, such as "New here? Create an account". */
export function AuthFooter({ children }: { children: ReactNode }) {
  return (
    <div className="mt-6 border-t border-border pt-5 text-center text-sm leading-relaxed text-muted-foreground">
      {children}
    </div>
  )
}

/**
 * The card shared by the sign-in pages, file password prompts and the
 * not-found page: one width, padding and title size.
 */
export function AuthCard({
  titleId,
  brand,
  icon,
  eyebrow,
  title,
  description,
  children,
}: {
  titleId: string
  brand?: ReactNode
  /** Shown in a tile above the title, as on a shared file's card. */
  icon?: ReactNode
  eyebrow?: ReactNode
  title: ReactNode
  description?: ReactNode
  children: ReactNode
}) {
  return (
    <section
      aria-labelledby={titleId}
      className="w-full rounded-lg border border-border bg-panel p-5 shadow-lg shadow-black/5 sm:p-8"
      data-flare-surface
    >
      {brand}
      {icon && (
        <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border bg-muted/30 text-foreground [&_svg]:h-6 [&_svg]:w-6">
          {icon}
        </div>
      )}
      <div className="mb-6 space-y-2 text-center">
        {eyebrow && (
          <p className="text-xs font-medium uppercase tracking-[.2em] text-muted-foreground">
            {eyebrow}
          </p>
        )}
        <h1 id={titleId} className="flare-title text-3xl">
          {title}
        </h1>
        {description && (
          <p className="text-balance text-sm leading-relaxed text-muted-foreground">
            {description}
          </p>
        )}
      </div>
      {children}
    </section>
  )
}

export function AuthShell({
  title,
  description,
  children,
}: {
  title: string
  description?: string
  children: ReactNode
}) {
  return (
    <main className="relative isolate min-h-[calc(100dvh-57px)] overflow-hidden">
      <DynamicBackground />
      <div className="relative mx-auto w-full max-w-[460px] px-4 pb-10 pt-3 sm:pt-[max(1rem,4vh)]">
        <div className="relative h-24 sm:h-[clamp(6rem,16vh,10rem)]">
          <Horizon
            centered
            className="flare-skyline absolute bottom-0 left-1/2 h-full max-w-none -translate-x-1/2"
          />
        </div>
        <AuthCard
          titleId="auth-title"
          title={title}
          description={description}
          brand={
            <div className="mb-3 flex justify-center">
              <Link
                href="/"
                className="min-w-0 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
              >
                <InstanceBrand
                  className="max-w-full gap-1.5"
                  iconClassName="h-9 w-9"
                  textClassName="text-3xl"
                />
              </Link>
            </div>
          }
        >
          {children}
        </AuthCard>
      </div>
    </main>
  )
}
