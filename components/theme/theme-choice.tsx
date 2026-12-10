'use client'

import type { FocusEvent, KeyboardEvent } from 'react'

import {
  type QueryClient,
  type QueryKey,
  useQueryClient,
} from '@tanstack/react-query'
import { useTheme } from 'next-themes'

import {
  PERSONAL_APPEARANCE,
  personalThemeMode,
} from '@/components/customization/personal-appearance'
import {
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from '@/components/ui/dropdown-menu'

import { apiRequest } from '@/lib/client/request'
import type { PersonalAppearance } from '@/lib/customization/schema'

import {
  accountKey,
  useAccountQuery,
  useSessionScope,
} from '@/hooks/use-account-query'
import { useToast } from '@/hooks/use-toast'

type Mode = PersonalAppearance['themeMode']
type Saved = { data?: unknown }

const PREFERENCES = '/api/customization/preferences'

// An account that has never chosen follows the instance's mode, which is one
// of these three: the row marks it, and needs no fourth choice for it.
const MODES = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
] as const satisfies readonly { value: Mode; label: string }[]

/**
 * Writes go one at a time, in the order they were chosen, and only the last
 * choice answers. Kept here, not in the menu, which closes while one is on
 * its way.
 */
let saving: Promise<unknown> = Promise.resolve()
let latest = 0
/** Choices still on their way, and what the account had saved before them. */
let unsaved = 0
let kept: Saved | undefined

async function save(
  client: QueryClient,
  key: QueryKey,
  themeMode: Mode,
  refused: (failure: unknown) => void
) {
  const choice = ++latest
  if (!unsaved++) kept = client.getQueryData<Saved>(key)
  // A read still on its way would put the old theme back.
  await client.cancelQueries({ queryKey: key })
  client.setQueryData<Saved>(key, { data: { themeMode } })
  saving = saving
    .then(() =>
      apiRequest<Saved>(PREFERENCES, {
        method: 'PATCH',
        body: { themeMode },
        whole: true,
        fallback: 'Your theme couldn’t be saved.',
      })
    )
    .then(
      (saved) => {
        kept = saved
        if (choice === latest) client.setQueryData<Saved>(key, saved)
      },
      (failure: unknown) => {
        if (choice !== latest) return
        refused(failure)
        // The theme the account has comes back at once. It is then read
        // again: a write can be saved without its answer arriving.
        if (!kept) return client.resetQueries({ queryKey: key })
        client.setQueryData<Saved>(key, kept)
        return client.invalidateQueries({ queryKey: key })
      }
    )
    .finally(() => {
      unsaved--
    })
}

/**
 * The row is one stop for Up and Down, and Left and Right move along it, so
 * the keyboard reads it as the single control it looks like.
 */
function moveFocus(event: KeyboardEvent<HTMLElement>) {
  const row = event.currentTarget.parentElement
  const menu = row?.closest('[role="menu"]')
  if (!row || !menu) return
  const along =
    event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
  const away = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
  if (
    (!along && !away) ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.shiftKey
  )
    return
  // Handled here, so the menu's own arrow keys don't also move.
  event.preventDefault()
  const choices = [...row.querySelectorAll<HTMLElement>('[role^="menuitem"]')]
  if (along) {
    choices[choices.indexOf(event.currentTarget) + along]?.focus()
    return
  }
  const others = [
    ...menu.querySelectorAll<HTMLElement>(
      '[role^="menuitem"]:not([data-disabled])'
    ),
  ].filter((item) => !row.contains(item))
  const after = others.findIndex(
    (item) =>
      row.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING
  )
  // Past either end, the menu wraps as its other items do.
  const before = after < 0 ? others.length - 1 : after - 1
  others.at(away > 0 ? Math.max(after, 0) : before)?.focus()
}

/**
 * Arrow keys arrive on the choice in effect, as in any group of radios,
 * not on whichever end of the row is nearest. The pointer goes where it
 * points (`data-input` comes from components/providers/input-modality.tsx).
 */
function arriveOnChoice(event: FocusEvent<HTMLElement>) {
  const row = event.currentTarget.parentElement
  if (
    document.documentElement.dataset.input !== 'keyboard' ||
    row?.contains(event.relatedTarget)
  )
    return
  row?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus()
}

/**
 * The account's theme, as one row of an open menu, for people who may choose
 * their own (`appearance.personal`). A choice shows at once and is saved to
 * the account, so it follows the person to other devices.
 */
export function ThemeChoice() {
  const { toast } = useToast()
  const client = useQueryClient()
  const key = accountKey(PERSONAL_APPEARANCE, useSessionScope(), PREFERENCES)
  // The answer the page itself is themed from (see AppearanceProvider).
  const own = personalThemeMode(
    useAccountQuery<Saved>(PERSONAL_APPEARANCE, PREFERENCES, {
      whole: true,
      retry: false,
    }).data?.data
  )
  // Without a choice of its own the account has the instance's mode, which
  // is the one the page is in.
  const { theme } = useTheme()
  const mode = own && own !== 'inherit' ? own : theme

  const choose = (themeMode: Mode) =>
    save(client, key, themeMode, (failure) =>
      toast({
        title: 'Couldn’t switch theme',
        description: failure instanceof Error ? failure.message : undefined,
        variant: 'destructive',
      })
    )

  return (
    <DropdownMenuRadioGroup
      aria-label="Theme"
      value={mode ?? ''}
      onValueChange={(value) => void choose(value as Mode)}
      className="flex gap-1"
    >
      {MODES.map((item) => (
        <DropdownMenuRadioItem
          key={item.value}
          value={item.value}
          // The page changes behind the menu, which stays for a second look.
          onSelect={(event) => event.preventDefault()}
          onKeyDown={moveFocus}
          onFocus={arriveOnChoice}
          // One of a row, like the Files sort menu's: the border marks the
          // choice, not a dot.
          className="min-w-0 flex-1 cursor-pointer justify-center rounded-lg border border-transparent px-1 py-1.5 text-muted-foreground data-[state=checked]:border-primary data-[state=checked]:bg-primary/10 data-[state=checked]:font-medium data-[state=checked]:text-foreground [&>span:first-child]:hidden"
        >
          {item.label}
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  )
}
