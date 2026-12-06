'use client'

import Link from 'next/link'

import { Github } from 'lucide-react'

import { pagePanelClassName } from '@/components/layout/page-header'
import { useAppearance } from '@/components/providers/appearance-context'
import { Button } from '@/components/ui/button'

import { cn } from '@/lib/utils'

export function Footer() {
  const { brand } = useAppearance()
  // The bar shares the content column's width and gutters, on the dashboard
  // and on public pages alike, and sits on the same glass as their panels.
  return (
    <footer className="relative z-10 mx-auto w-full max-w-7xl px-4 py-6">
      <div
        className={cn(
          pagePanelClassName,
          'flex flex-col items-start justify-between gap-2 px-5 py-3 sm:flex-row sm:items-center sm:gap-3 sm:px-6 sm:py-4'
        )}
      >
        <p className="text-balance text-sm leading-relaxed text-muted-foreground">
          {brand.footerText}
        </p>
        <Button
          variant="outline"
          size="sm"
          className="h-9 shrink-0 bg-background/60 sm:h-8"
          asChild
        >
          <Link
            href="https://github.com/FlintSH/flare"
            target="_blank"
            rel="noopener noreferrer"
          >
            <Github aria-hidden="true" />
            View on GitHub
          </Link>
        </Button>
      </div>
    </footer>
  )
}
