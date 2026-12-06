'use client'

import { useAppearance } from '@/components/providers/appearance-context'

/** The published tagline under the welcome page's brand, if there is one. */
export function WelcomeTagline() {
  const { brand } = useAppearance()
  if (!brand.tagline) return null
  return (
    <p className="mt-4 max-w-xl text-balance text-base leading-relaxed text-muted-foreground sm:text-lg">
      {brand.tagline}
    </p>
  )
}
