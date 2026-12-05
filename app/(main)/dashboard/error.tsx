'use client'

import { AlertCircle, RefreshCw } from 'lucide-react'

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
      <h1 className="mb-6 text-2xl font-semibold tracking-tight">
        Couldn’t load this page
      </h1>
      <Button onClick={retry}>
        <RefreshCw aria-hidden="true" />
        Try again
      </Button>
    </section>
  )
}
