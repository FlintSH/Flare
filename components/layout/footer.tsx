'use client'

import Link from 'next/link'

import { Github } from 'lucide-react'

import { useAppearance } from '@/components/providers/appearance-context'
import { Button } from '@/components/ui/button'

import { cn } from '@/lib/utils'

export function Footer({ compact = false }: { compact?: boolean }) {
  const { brand } = useAppearance()
  // The bar shares the content column's width and gutters, on the dashboard
  // and on public pages alike.
  return (
    <footer className="relative z-10 mx-auto w-full max-w-7xl px-4 py-6">
      <div
        className={cn(
          'flex flex-col items-start justify-between gap-3 border-t border-border py-4 sm:flex-row sm:items-center',
          compact ? 'text-xs' : 'text-sm'
        )}
      >
        <p className="text-balance leading-relaxed text-muted-foreground">
          {brand.footerText}
        </p>
        <Button
          variant="ghost"
          size="sm"
          className="-ml-2 h-9 shrink-0 px-2 text-muted-foreground sm:-mr-2 sm:ml-0 sm:h-8"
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
