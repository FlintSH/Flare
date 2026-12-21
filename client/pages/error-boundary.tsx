import { Component, type ErrorInfo, type ReactNode } from 'react'

import { AlertCircle, ArrowRight, RefreshCcw } from 'lucide-react'

import { PublicState } from '@/components/auth/public-state'
import { Footer } from '@/components/layout/footer'
import { pagePanelClassName } from '@/components/layout/page-header'
import { Button } from '@/components/ui/button'

import Link from '@/lib/router/link'

import {
  cameFromChunkReload,
  isChunkLoadError,
  reloadAfterChunkError,
  reloadPage,
} from '../chunk-recovery'

/** How long a reload may take before the page shows its error after all. */
const RELOAD_GRACE_MS = 5_000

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
  /** The page is reloading to pick up the build the server runs now. */
  reloading: boolean
  resetKey?: string
}

export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  private reloadTimer: ReturnType<typeof setTimeout> | null = null

  constructor(props: ErrorBoundaryProps) {
    super(props)
    this.state = {
      hasError: false,
      chunkError: false,
      reloading: false,
      resetKey: props.resetKey,
    }
  }

  static getDerivedStateFromError(error: unknown): Partial<ErrorBoundaryState> {
    // A tab opened before an upgrade asks for chunks the new build replaced.
    // A full load brings the page in from the new build, as a navigation
    // between builds always did; once that reload has happened, a chunk that
    // still fails shows the error.
    const chunkError = isChunkLoadError(error)
    return {
      hasError: true,
      chunkError,
      reloading: chunkError && !cameFromChunkReload(),
    }
  }

  static getDerivedStateFromProps(
    props: ErrorBoundaryProps,
    state: ErrorBoundaryState
  ): Partial<ErrorBoundaryState> | null {
    if (props.resetKey !== state.resetKey) {
      return {
        hasError: false,
        chunkError: false,
        reloading: false,
        resetKey: props.resetKey,
      }
    }
    return null
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Unhandled SPA error:', error, info.componentStack)
    if (!this.state.reloading) return
    this.clearReloadTimer()
    if (!reloadAfterChunkError()) {
      this.setState({ reloading: false })
      return
    }
    // Still here: the reload was refused, for example at a "Leave site?"
    // prompt, or is slow. Show the error and its Try again.
    this.reloadTimer = setTimeout(() => {
      this.reloadTimer = null
      this.setState({ reloading: false })
    }, RELOAD_GRACE_MS)
  }

  override componentDidUpdate() {
    if (!this.state.reloading) this.clearReloadTimer()
  }

  override componentWillUnmount() {
    this.clearReloadTimer()
  }

  private clearReloadTimer() {
    if (this.reloadTimer !== null) {
      clearTimeout(this.reloadTimer)
      this.reloadTimer = null
    }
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
    if (this.state.hasError) {
      // A reload is on its way; showing the error first would only flash.
      if (this.state.reloading) return null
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
