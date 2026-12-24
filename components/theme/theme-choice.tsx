import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTheme } from 'next-themes'

import { PERSONAL_APPEARANCE } from '@/components/customization/personal-appearance'
import { moveAlongRow } from '@/components/shared/move-along-row'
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
type Saved = { data?: PersonalAppearance }

const PREFERENCES = '/api/customization/preferences'

// An account that has never chosen follows the instance's mode, which is one
// of these three: the row marks it, and needs no fourth choice for it.
const MODES = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
] as const satisfies readonly { value: Mode; label: string }[]

/**
 * What the account had saved when the choices still on their way were made.
 * Kept here, not in the menu, which may close and open again meanwhile.
 */
let kept: Saved | undefined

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
  const own = useAccountQuery<Saved>(PERSONAL_APPEARANCE, PREFERENCES, {
    whole: true,
    retry: false,
  }).data?.data?.themeMode
  // Without a choice of its own the account has the instance's mode, which
  // is the one the page is in.
  const { theme } = useTheme()
  const mode = own && own !== 'inherit' ? own : theme

  // Only the last choice answers: earlier ones, still counted, stay silent.
  const last = () => client.isMutating({ mutationKey: [PREFERENCES] }) === 1
  const { mutate } = useMutation({
    mutationKey: [PREFERENCES],
    // Writes go one at a time, in the order they were chosen.
    scope: { id: PREFERENCES },
    // Offline, a choice fails at once instead of waiting in silence.
    networkMode: 'always',
    mutationFn: (themeMode: Mode) =>
      apiRequest<Saved>(PREFERENCES, {
        method: 'PATCH',
        body: { themeMode },
        whole: true,
        fallback: 'Your theme couldn’t be saved.',
      }),
    onMutate: async (themeMode) => {
      if (last()) kept = client.getQueryData<Saved>(key)
      // A read still on its way would put the old theme back.
      await client.cancelQueries({ queryKey: key })
      client.setQueryData<Saved>(key, { data: { themeMode } })
    },
    onSuccess: (saved) => {
      kept = saved
      if (last()) client.setQueryData<Saved>(key, saved)
    },
    onError: (failure) => {
      if (!last()) return
      toast({
        title: 'Couldn’t switch theme',
        description: failure.message,
        variant: 'destructive',
      })
      // The theme the account had comes back at once. It is then read again:
      // a write can be saved without its answer arriving. Not awaited, so the
      // next choice doesn't wait for the read.
      if (kept) {
        client.setQueryData<Saved>(key, kept)
        void client.invalidateQueries({ queryKey: key })
      } else void client.resetQueries({ queryKey: key })
    },
  })

  return (
    <DropdownMenuRadioGroup
      aria-label="Theme"
      value={mode ?? ''}
      onValueChange={(value) => mutate(value as Mode)}
      onKeyDown={moveAlongRow}
      className="flex gap-1"
    >
      {MODES.map((item) => (
        <DropdownMenuRadioItem
          key={item.value}
          value={item.value}
          // The page changes behind the menu, which stays for a second look.
          onSelect={(event) => event.preventDefault()}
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
