import type { PersonalAppearance } from '@/lib/customization/schema'

/** The account query that holds the signed-in person's own appearance choice. */
export const PERSONAL_APPEARANCE = 'appearance-preference'

type PersonalMode = PersonalAppearance['themeMode']

// Every mode an account can choose; a new one in the schema fails to compile
// here until it is listed.
const PERSONAL_MODES = {
  inherit: true,
  system: true,
  light: true,
  dark: true,
} satisfies Record<PersonalMode, true>

/**
 * The mode in a saved preference, or null when the reply isn't one. It reads
 * what `personalAppearanceSchema` accepts, by hand: this provider is on every
 * page, and the schema would bring its validator to all of them.
 */
export function personalThemeMode(preference: unknown): PersonalMode | null {
  if (
    !preference ||
    typeof preference !== 'object' ||
    Array.isArray(preference) ||
    Object.keys(preference).some((key) => key !== 'themeMode')
  )
    return null
  const { themeMode = 'inherit' } = preference as { themeMode?: unknown }
  return typeof themeMode === 'string' &&
    Object.hasOwn(PERSONAL_MODES, themeMode)
    ? (themeMode as PersonalMode)
    : null
}
