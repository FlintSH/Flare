'use client'

import { createContext, useContext } from 'react'

import Link from 'next/link'

import {
  INSTANCE_PAGES,
  INSTANCE_PAGE_PATHS,
  INSTANCE_PAGE_TITLES,
  type PublishedPages,
} from '@/lib/instance-pages'
import { cn } from '@/lib/utils'

const NONE: PublishedPages = { terms: false, privacy: false, contact: false }
const PublishedPagesContext = createContext<PublishedPages>(NONE)

/** Which of the instance's pages have text, for the links to them. */
export function PublishedPagesProvider({
  pages,
  children,
}: {
  pages: PublishedPages
  children: React.ReactNode
}) {
  return (
    <PublishedPagesContext.Provider value={pages}>
      {children}
    </PublishedPagesContext.Provider>
  )
}

export const usePublishedPages = () => useContext(PublishedPagesContext)

const linkClassName =
  'rounded-sm underline-offset-4 transition-colors hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background'

/** Terms, Privacy and Contact, each only once it has text. */
export function InstancePageLinks({ className }: { className?: string }) {
  const pages = usePublishedPages()
  const shown = INSTANCE_PAGES.filter((page) => pages[page])
  if (!shown.length) return null
  return (
    <nav
      aria-label="About this instance"
      className={cn(
        'flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground',
        className
      )}
    >
      {shown.map((page) => (
        <Link
          key={page}
          href={INSTANCE_PAGE_PATHS[page]}
          className={linkClassName}
        >
          {INSTANCE_PAGE_TITLES[page]}
        </Link>
      ))}
    </nav>
  )
}

/** A shared file or folder's way to reach the instance, once Contact has text. */
export function ReportLink({ className }: { className?: string }) {
  const { contact } = usePublishedPages()
  if (!contact) return null
  return (
    <Link
      href={INSTANCE_PAGE_PATHS.contact}
      prefetch={false}
      className={cn('text-xs text-muted-foreground', linkClassName, className)}
    >
      Report
    </Link>
  )
}
