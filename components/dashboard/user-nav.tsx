'use client'

import { useId, useRef } from 'react'

import { usePathname } from 'next/navigation'

import { LogOut, Search } from 'lucide-react'
import { useSession } from 'next-auth/react'

import { IntentLink } from '@/components/shared/intent-link'
import { ThemeChoice } from '@/components/theme/theme-choice'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

import { findShortcut, openFind } from '@/lib/client/find'
import { hasPermission } from '@/lib/permissions/catalog'
import { cn } from '@/lib/utils'

import { useHydrated } from '@/hooks/use-hydrated'
import { useSignOut } from '@/hooks/use-sign-out'

import { barMenuItemClassName, barMenuProps } from './bar-menu'
import { PROFILE_ITEM, isCurrentPage } from './navigation'

/**
 * The account menu: who is signed in, search, their profile, their theme,
 * and signing out.
 */
export function UserNav() {
  const { data: session } = useSession()
  const pathname = usePathname()
  const signOut = useSignOut()
  const user = session?.user
  const initials = user?.name
    ?.split(' ')
    .map((n) => n[0])
    .join('')
    .slice(0, 2)
    .toUpperCase()
  const onProfile = isCurrentPage(pathname, PROFILE_ITEM.href)
  const accountId = useId()
  // Search was chosen: it opens once the menu has closed and let go of focus.
  const searching = useRef(false)
  // The key depends on the reader's platform, so it waits for hydration.
  const shortcut = useHydrated() ? findShortcut() : ''

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          aria-label="Account menu"
          aria-current={onProfile ? 'true' : undefined}
          className={cn(
            'relative h-9 w-9 rounded-full p-0 ring-offset-2 ring-offset-background hover:bg-transparent hover:ring-2 hover:ring-primary/40 focus-visible:ring-[3px]',
            // Profile has no place in the bar, so the avatar marks it instead,
            // thinner than the focus ring so focus still shows.
            onProfile
              ? 'ring-1 ring-primary'
              : 'data-[state=open]:ring-2 data-[state=open]:ring-border'
          )}
        >
          <Avatar className="h-9 w-9">
            <AvatarImage src={user?.image || undefined} alt="" />
            {/* The edge keeps light initials from melting into a light bar. */}
            <AvatarFallback className="border border-primary/25 bg-primary/10 font-semibold text-primary">
              {initials || 'F'}
            </AvatarFallback>
          </Avatar>
        </Button>
      </DropdownMenuTrigger>
      {/* Named after the account, so screen readers hear who is signed in. */}
      <DropdownMenuContent
        {...barMenuProps}
        aria-labelledby={accountId}
        onCloseAutoFocus={(event) => {
          if (!searching.current) return barMenuProps.onCloseAutoFocus(event)
          searching.current = false
          // The button takes focus back first, so search returns it there.
          openFind()
        }}
      >
        <DropdownMenuLabel
          id={accountId}
          className="flex flex-col px-2.5 py-2 font-normal"
        >
          <span
            className="truncate text-sm font-medium text-foreground"
            title={user?.name}
          >
            {user?.name}
          </span>
          <span
            className="truncate text-xs text-muted-foreground"
            title={user?.email}
          >
            {user?.email}
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator className="-mx-1.5" />
        {/* The pointer's way to what ⌘K opens. */}
        <DropdownMenuItem
          onSelect={() => {
            searching.current = true
          }}
          className={barMenuItemClassName}
        >
          <Search className="text-muted-foreground" aria-hidden="true" />
          Search
          {shortcut && <DropdownMenuShortcut>{shortcut}</DropdownMenuShortcut>}
        </DropdownMenuItem>
        <DropdownMenuItem asChild className={barMenuItemClassName}>
          <IntentLink
            href={PROFILE_ITEM.href}
            aria-current={onProfile ? 'page' : undefined}
          >
            <PROFILE_ITEM.icon
              className={cn(
                'text-muted-foreground',
                onProfile && 'text-primary'
              )}
              aria-hidden="true"
            />
            {PROFILE_ITEM.label}
          </IntentLink>
        </DropdownMenuItem>
        {hasPermission(user, 'appearance.personal') && (
          <>
            <DropdownMenuSeparator className="-mx-1.5" />
            <ThemeChoice />
          </>
        )}
        <DropdownMenuSeparator className="-mx-1.5" />
        <DropdownMenuItem onSelect={signOut} className={barMenuItemClassName}>
          <LogOut className="text-muted-foreground" aria-hidden="true" />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
