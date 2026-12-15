'use client'

import { AlertCircle, RefreshCcw } from 'lucide-react'

import { pagePanelClassName } from '@/components/layout/page-header'
import { Button } from '@/components/ui/button'

/** Keep workspace navigation available when one dashboard page fails. */
export default function DashboardError({
  retry,
}: {
  error: Error & { digest?: string }
  retry: () => void
}) {
  return (
    <section className={`${pagePanelClassName} mx-auto max-w-xl text-center`}>
      <AlertCircle
        aria-hidden="true"
        className="mx-auto mb-4 h-8 w-8 text-destructive"
      />
      <h1 className="mb-2 text-balance text-2xl font-semibold tracking-tight">
        Couldn’t load this page
      </h1>
      <p className="mb-6 text-pretty text-sm leading-relaxed text-muted-foreground">
        Try again in a moment or use the menu to open another page.
      </p>
      <Button onClick={retry}>
        <RefreshCcw aria-hidden="true" />
        Try again
      </Button>
    </section>
  )
}
