import { Component, type ErrorInfo, type ReactNode } from 'react'

import { AlertCircle, ArrowRight, RefreshCcw } from 'lucide-react'

import { PublicState } from '@/components/auth/public-state'
import { Footer } from '@/components/layout/footer'
import { pagePanelClassName } from '@/components/layout/page-header'
import { Button } from '@/components/ui/button'

import Link from '@/lib/router/link'

import {
  isChunkLoadError,
  reloadAfterChunkError,
  reloadPage,
} from '../chunk-recovery'

interface ErrorBoundaryProps {
  /** Resets the caught error whenever this key changes (e.g. pathname). */
  resetKey?: string
  fallback: (retry: () => void) => ReactNode
  children: ReactNode
}

interface ErrorBoundaryState {
  hasError: boolean
  /** A chunk of the page couldn't load: retrying loads the page again. */
  chunkError: boolean
  resetKey?: string
}

export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  override state: ErrorBoundaryState = {
    hasError: false,
    chunkError: false,
    resetKey: this.props.resetKey,
  }

  static getDerivedStateFromError(error: unknown): Partial<ErrorBoundaryState> {
    return { hasError: true, chunkError: isChunkLoadError(error) }
  }

  static getDerivedStateFromProps(
    props: ErrorBoundaryProps,
    state: ErrorBoundaryState
  ): Partial<ErrorBoundaryState> | null {
    if (props.resetKey !== state.resetKey) {
      return { hasError: false, chunkError: false, resetKey: props.resetKey }
    }
    return null
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Unhandled SPA error:', error, info.componentStack)
    // A tab opened before an upgrade asks for chunks the new build replaced:
    // load the page from the new build. The error shows until it is there.
    if (this.state.chunkError) reloadAfterChunkError()
  }

  private handleRetry = () => {
    // React keeps a failed import, so retrying in place would show the same
    // error: load the page from the server instead.
    if (this.state.chunkError) {
      reloadPage()
      return
    }
    this.setState({ hasError: false })
  }

  override render() {
    return this.state.hasError
      ? this.props.fallback(this.handleRetry)
      : this.props.children
  }
}

export function AppErrorFallback({ onRetry }: { onRetry: () => void }) {
  return (
    <PublicState
      title="Couldn’t load this page"
      description="Try again in a moment."
    >
      <div className="flex flex-col gap-3">
        <Button className="h-11 w-full" onClick={onRetry}>
          <RefreshCcw />
          Try again
        </Button>
        <Button variant="outline" className="h-11 w-full" asChild>
          <Link href="/dashboard">Go to your files</Link>
        </Button>
      </div>
    </PublicState>
  )
}

export function DashboardErrorFallback({ onRetry }: { onRetry: () => void }) {
  return (
    <section className={`${pagePanelClassName} mx-auto max-w-xl text-center`}>
      <AlertCircle className="mx-auto mb-4 h-8 w-8 text-destructive" />
      <h1 className="mb-2 text-balance text-2xl font-semibold tracking-tight">
        Couldn’t load this page
      </h1>
      <p className="mb-6 text-pretty text-sm leading-relaxed text-muted-foreground">
        Try again in a moment or use the menu to open another page.
      </p>
      <Button onClick={onRetry}>
        <RefreshCcw />
        Try again
      </Button>
    </section>
  )
}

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
          <ArrowRight />
        </Link>
      </Button>
    </PublicState>
  )
}
