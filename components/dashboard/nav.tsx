'use client'

import { useId, useRef, useState } from 'react'

import { usePathname } from 'next/navigation'

import { ChevronDown, LogOut, Menu, Search, Wrench } from 'lucide-react'
import { useSession } from 'next-auth/react'

import { InstanceBrand } from '@/components/customization/instance-brand'
import { IntentLink, PendingHint } from '@/components/shared/intent-link'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet'

import { openFind } from '@/lib/client/find'
import { cn } from '@/lib/utils'

import { useSignOut } from '@/hooks/use-sign-out'

import { barMenuItemClassName, barMenuProps } from './bar-menu'
import {
  type AdminNavigationItem,
  type NavigationItem,
  PROFILE_ITEM,
  dashboardHome,
  dashboardNavigation,
  isCurrentPage,
} from './navigation'

const pillClassName =
  'relative h-9 gap-2 rounded-lg border border-transparent px-3.5 text-sm font-medium text-muted-foreground hover:bg-background/60 hover:text-foreground'
const activePillClassName =
  'border-border bg-background text-foreground shadow-sm dark:border-border/60'

const sheetItemClassName =
  'h-10 w-full justify-start gap-2 rounded-lg border border-transparent text-muted-foreground hover:text-foreground'
const sheetHeadingClassName =
  'mb-2 px-4 text-[11px] font-medium uppercase tracking-[.2em] text-muted-foreground'

const ATTENTION = 'A plugin needs attention'
/** The page a dot marks when a plugin is paused or failing. */
const PLUGINS = '/dashboard/plugins'

/** A warning dot on a place that needs someone. */
function AttentionDot({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'absolute h-2 w-2 rounded-full bg-warning ring-2 ring-background',
        className
      )}
    />
  )
}

function NavPill({
  item,
  pathname,
  flagged = false,
}: {
  item: NavigationItem
  pathname: string | null
  flagged?: boolean
}) {
  const isActive = isCurrentPage(pathname, item.href)
  return (
    <Button
      variant="ghost"
      className={cn(pillClassName, isActive && activePillClassName)}
      asChild
    >
      <IntentLink href={item.href} aria-current={isActive ? 'page' : undefined}>
        <item.icon
          className={cn('h-4 w-4', isActive && 'text-primary')}
          aria-hidden="true"
        />
        {item.label}
        {flagged && (
          <>
            <AttentionDot className="right-1 top-1" />
            <span className="sr-only">: {ATTENTION}</span>
          </>
        )}
        <PendingHint />
      </IntentLink>
    </Button>
  )
}

/** One place in the bar for every administration page this person can open. */
function AdminMenu({
  items,
  pathname,
  attention,
}: {
  items: readonly AdminNavigationItem[]
  pathname: string | null
  attention: boolean
}) {
  const inside = items.some((item) => isCurrentPage(pathname, item.href))
  const flagged = attention && items.some((item) => item.href === PLUGINS)
  const hintId = useId()
  return (
    // Not modal, so one click on another place in the bar closes the menu
    // and opens that place.
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          aria-current={inside ? 'true' : undefined}
          className={cn(
            pillClassName,
            'group pr-2.5 data-[state=open]:text-foreground',
            // Open reads as engaged, not as the raised current page.
            inside
              ? activePillClassName
              : 'data-[state=open]:bg-foreground/[0.06]'
          )}
        >
          <Wrench
            className={cn('h-4 w-4', inside && 'text-primary')}
            aria-hidden="true"
          />
          Admin
          {flagged && (
            <>
              <AttentionDot className="right-1 top-1" />
              <span className="sr-only">: {ATTENTION}</span>
            </>
          )}
          <ChevronDown
            className="!-ml-1 !size-3.5 opacity-60 transition-transform duration-200 group-data-[state=open]:rotate-180 motion-reduce:transition-none"
            aria-hidden="true"
          />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent {...barMenuProps}>
        {items.map((item, index) => {
          const isActive = isCurrentPage(pathname, item.href)
          const needs = attention && item.href === PLUGINS
          return (
            <DropdownMenuItem
              key={item.href}
              asChild
              className={barMenuItemClassName}
            >
              {/* The label names the item; the hint is read as its
                  description rather than as part of the name. */}
              <IntentLink
                href={item.href}
                aria-current={isActive ? 'page' : undefined}
                aria-describedby={`${hintId}-${index}`}
              >
                {/* The current page's tile is raised like its pill would be. */}
                <span
                  className={cn(
                    'relative flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border/60 bg-background/60 text-muted-foreground',
                    isActive &&
                      'border-border bg-background text-primary shadow-sm'
                  )}
                >
                  <item.icon className="h-4 w-4" aria-hidden="true" />
                  {needs && <AttentionDot className="-right-0.5 -top-0.5" />}
                </span>
                <span className="flex min-w-0 flex-col">
                  <span className="font-medium text-foreground">
                    {item.label}
                  </span>
                  <span
                    id={`${hintId}-${index}`}
                    aria-hidden="true"
                    className={cn(
                      'truncate text-xs',
                      needs ? 'text-warning' : 'text-muted-foreground'
                    )}
                  >
                    {needs ? ATTENTION : item.hint}
                  </span>
                </span>
              </IntentLink>
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function SheetLinks({
  items,
  pathname,
  onNavigate,
  attention = false,
}: {
  items: readonly NavigationItem[]
  pathname: string | null
  onNavigate: () => void
  attention?: boolean
}) {
  return items.map((item) => {
    const isActive = isCurrentPage(pathname, item.href)
    const needs = attention && item.href === PLUGINS
    return (
      <Button
        key={item.href}
        variant="ghost"
        asChild
        className={cn(
          sheetItemClassName,
          isActive && 'border-border/60 bg-accent text-accent-foreground'
        )}
      >
        <IntentLink
          href={item.href}
          onClick={onNavigate}
          aria-current={isActive ? 'page' : undefined}
        >
          <item.icon
            className={cn('h-4 w-4', isActive && 'text-primary')}
            aria-hidden="true"
          />
          {item.label}
          {needs && (
            <>
              <span
                aria-hidden="true"
                className="ml-auto h-2 w-2 rounded-full bg-warning"
              />
              <span className="sr-only">: {ATTENTION}</span>
            </>
          )}
        </IntentLink>
      </Button>
    )
  })
}

export function DashboardNav({
  attention = false,
}: {
  /** A plugin is paused or failing: a dot marks Plugins and the Admin menu. */
  attention?: boolean
} = {}) {
  const pathname = usePathname()
  const [open, setOpen] = useState(false)
  const { data: session, status } = useSession()
  const signOut = useSignOut()
  const { workspace, admin } = dashboardNavigation(session?.user)
  const close = () => setOpen(false)
  // Search was chosen in the sheet: it opens once the sheet has closed.
  const searching = useRef(false)
  const headingId = useId()
  // However many pages it holds, administration takes one place in the bar.
  const places = workspace.length + Math.min(admin.length, 1)
  // Four places fit beside the brand from tablet width; more need 900px.
  const roomy = places <= 4
  // Keep the menu button in place while the session loads, so it doesn't
  // pop in on phones once permissions arrive.
  const showMenuButton = places > 0 || status === 'loading'

  return (
    <nav
      aria-label="Main navigation"
      className="flex min-w-0 flex-1 items-center gap-4"
    >
      <IntentLink
        href={dashboardHome(session?.user)}
        aria-label="Go to your dashboard"
        className="flex min-w-0 max-w-[180px] shrink items-center rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background xl:max-w-[220px]"
      >
        <InstanceBrand iconClassName="h-6 w-6 text-primary" />
      </IntentLink>

      {showMenuButton && (
        <div
          className={cn(
            'ml-auto flex items-center gap-2',
            roomy ? 'md:hidden' : 'min-[900px]:hidden'
          )}
        >
          <Sheet open={open} onOpenChange={setOpen}>
            <SheetTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label={
                  attention
                    ? `Open navigation: ${ATTENTION}`
                    : 'Open navigation'
                }
                className="relative"
              >
                <Menu className="h-5 w-5" />
                {attention && <AttentionDot className="right-1.5 top-1.5" />}
              </Button>
            </SheetTrigger>
            <SheetContent
              side="right"
              className="overflow-y-auto"
              // Search opens once the sheet has closed and the menu button
              // has focus again, where search returns it.
              onCloseAutoFocus={() => {
                if (!searching.current) return
                searching.current = false
                openFind()
              }}
            >
              <SheetTitle>Navigation</SheetTitle>
              <SheetDescription className="sr-only">
                Navigate your files and tools, your account, and this
                instance&apos;s administration.
              </SheetDescription>
              <div className="mt-4 space-y-6">
                <div className="space-y-1">
                  <Button
                    variant="ghost"
                    className={sheetItemClassName}
                    onClick={() => {
                      searching.current = true
                      close()
                    }}
                  >
                    <Search className="h-4 w-4" aria-hidden="true" />
                    Search
                  </Button>
                  <SheetLinks
                    items={workspace}
                    pathname={pathname}
                    onNavigate={close}
                  />
                </div>
                {admin.length > 0 && (
                  <section
                    aria-labelledby={`${headingId}-admin`}
                    className="space-y-1"
                  >
                    <h3
                      id={`${headingId}-admin`}
                      className={sheetHeadingClassName}
                    >
                      Admin
                    </h3>
                    <SheetLinks
                      items={admin}
                      pathname={pathname}
                      onNavigate={close}
                      attention={attention}
                    />
                  </section>
                )}
                {/* The avatar's menu, repeated so the sheet lists everything. */}
                <section
                  aria-labelledby={`${headingId}-account`}
                  className="space-y-1"
                >
                  <h3
                    id={`${headingId}-account`}
                    className={sheetHeadingClassName}
                  >
                    Account
                  </h3>
                  <SheetLinks
                    items={[PROFILE_ITEM]}
                    pathname={pathname}
                    onNavigate={close}
                  />
                  <Button
                    variant="ghost"
                    className={sheetItemClassName}
                    onClick={signOut}
                  >
                    <LogOut className="h-4 w-4" aria-hidden="true" />
                    Sign out
                  </Button>
                </section>
              </div>
            </SheetContent>
          </Sheet>
        </div>
      )}

      {places > 0 && (
        <div
          className={cn(
            'hidden min-w-0 flex-1 justify-center',
            roomy ? 'md:flex' : 'min-[900px]:flex'
          )}
        >
          {/* In light mode the track is a step darker, so the raised white
              pill of the current page stands out from it. */}
          <div className="flex items-center gap-1 rounded-xl border border-border/40 bg-muted/60 p-1 dark:bg-muted/25">
            {workspace.map((item) => (
              <NavPill key={item.href} item={item} pathname={pathname} />
            ))}
            {workspace.length > 0 && admin.length > 0 && (
              <span aria-hidden="true" className="mx-1 h-5 w-px bg-border" />
            )}
            {admin.length === 1 ? (
              <NavPill
                item={admin[0]}
                pathname={pathname}
                flagged={attention && admin[0].href === PLUGINS}
              />
            ) : (
              admin.length > 1 && (
                <AdminMenu
                  items={admin}
                  pathname={pathname}
                  attention={attention}
                />
              )
            )}
          </div>
        </div>
      )}
    </nav>
  )
}
