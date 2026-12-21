'use client'

import { useEffect } from 'react'

import { useTheme } from 'next-themes'

import {
  PERSONAL_APPEARANCE,
  personalThemeMode,
} from '@/components/customization/personal-appearance'
import { AppearanceContext } from '@/components/providers/appearance-context'

import { useSession } from '@/lib/auth/client'
import type { AppearanceDocument } from '@/lib/customization/schema'
import { usePathname } from '@/lib/router/navigation'

import { useAccountQuery } from '@/hooks/use-account-query'

export function AppearanceProvider({
  appearance,
  legacyTheme,
  children,
}: {
  appearance: AppearanceDocument
  legacyTheme: string
  children: React.ReactNode
}) {
  const { status } = useSession()
  const pathname = usePathname()
  const { setTheme } = useTheme()
  // The instance appearance stays if preferences are unavailable.
  const personalMode = personalThemeMode(
    useAccountQuery<{ data?: unknown }>(
      PERSONAL_APPEARANCE,
      '/api/customization/preferences',
      { whole: true, retry: false }
    ).data?.data
  )

  useEffect(() => {
    if (status === 'loading') return
    const instanceMode = appearance.theme.enabled
      ? appearance.theme.defaultMode
      : legacyTheme
    const mode =
      pathname.startsWith('/dashboard') &&
      personalMode &&
      personalMode !== 'inherit'
        ? personalMode
        : instanceMode
    setTheme(mode)
  }, [
    appearance.theme.defaultMode,
    appearance.theme.enabled,
    legacyTheme,
    pathname,
    personalMode,
    setTheme,
    status,
  ])

  return (
    <AppearanceContext.Provider value={appearance}>
      {children}
    </AppearanceContext.Provider>
  )
}
