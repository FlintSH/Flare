import { Component, type ErrorInfo, type ReactNode } from 'react'

import { AlertCircle, ArrowRight, RefreshCcw } from 'lucide-react'

import { PublicState } from '@/components/auth/public-state'
import { Footer } from '@/components/layout/footer'
import { pagePanelClassName } from '@/components/layout/page-header'
import { Button } from '@/components/ui/button'

import Link from '@/lib/router/link'

interface ErrorBoundaryProps {
  /** Resets the caught error whenever this key changes (e.g. pathname). */
  resetKey?: string
  fallback: (retry: () => void) => ReactNode
  children: ReactNode
}

interface ErrorBoundaryState {
  hasError: boolean
  resetKey?: string
}

export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  constructor(props: ErrorBoundaryProps) {
    super(props)
    this.state = { hasError: false, resetKey: props.resetKey }
  }

  static getDerivedStateFromError(): Partial<ErrorBoundaryState> {
    return { hasError: true }
  }

  static getDerivedStateFromProps(
    props: ErrorBoundaryProps,
    state: ErrorBoundaryState
  ): Partial<ErrorBoundaryState> | null {
    if (props.resetKey !== state.resetKey) {
      return { hasError: false, resetKey: props.resetKey }
    }
    return null
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Unhandled SPA error:', error, info.componentStack)
  }

  private handleRetry = () => {
    this.setState({ hasError: false })
  }

  override render() {
    if (this.state.hasError) {
      return this.props.fallback(this.handleRetry)
    }
    return this.props.children
  }
}

/** Matches the original `app/(main)/error.tsx` root boundary fallback. */
export function AppErrorFallback({ onRetry }: { onRetry: () => void }) {
  return (
    <PublicState
      title="Couldn’t load this page"
      description="Try again in a moment."
    >
      <div className="flex flex-col gap-3">
        <Button className="h-11 w-full" onClick={onRetry}>
          <RefreshCcw aria-hidden="true" />
          Try again
        </Button>
        <Button variant="outline" className="h-11 w-full" asChild>
          <Link href="/dashboard">Go to your files</Link>
        </Button>
      </div>
    </PublicState>
  )
}

/** Matches the original `app/(main)/dashboard/error.tsx` fallback. */
export function DashboardErrorFallback({ onRetry }: { onRetry: () => void }) {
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
      <Button onClick={onRetry}>
        <RefreshCcw aria-hidden="true" />
        Try again
      </Button>
    </section>
  )
}

/** Matches the original `app/(main)/not-found.tsx` view. */
export function NotFoundPage({ showFooter = false }: { showFooter?: boolean }) {
  return (
    <PublicState
      title="Page not found"
      description="Check the address or ask the sender for a new link."
      footer={showFooter ? <Footer /> : undefined}
    >
      <Button asChild className="h-11 w-full">
        <Link href="/dashboard">
          Go to your files
          <ArrowRight aria-hidden="true" />
        </Link>
      </Button>
    </PublicState>
  )
}
