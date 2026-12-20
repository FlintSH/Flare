export const SETTINGS_SECTIONS = [
  'general',
  'access',
  'storage',
  'appearance',
  'email',
  'maintenance',
] as const

export const PROFILE_SECTIONS = [
  'account',
  'security',
  'uploads',
  'integrations',
  'embeds',
  'invites',
  'data',
] as const

type ProfileSection = (typeof PROFILE_SECTIONS)[number]

/** Where an old address leads now. Without an anchor: the top of the section. */
type PreferenceTarget<T extends string> = { section: T; anchor?: string }

/** Sections that are gone, by the name they had in `?section=`. */
export type PreferenceSectionAliases<T extends string> = Readonly<
  Record<string, PreferenceTarget<T>>
>

/** Cards that moved or merged, by their old `section#anchor`. */
export type PreferenceAnchorAliases<T extends string> = Readonly<
  Record<string, PreferenceTarget<T>>
>

export const SETTINGS_SECTION_ALIASES = {
  advanced: { section: 'appearance', anchor: 'advanced-styles' },
  about: { section: 'general', anchor: 'instance-information' },
} as const satisfies PreferenceSectionAliases<
  (typeof SETTINGS_SECTIONS)[number]
>

/** The theme is chosen in the account menu now, so its section is Account. */
export const PROFILE_SECTION_ALIASES = {
  appearance: { section: 'account' },
} as const satisfies PreferenceSectionAliases<ProfileSection>

export const PROFILE_ANCHOR_ALIASES = {
  // Account used to hold everything that is now Security.
  'account#sign-in-security': {
    section: 'security',
    anchor: 'sign-in-security',
  },
  'account#password': { section: 'security', anchor: 'password' },
  'account#active-sessions': { section: 'security', anchor: 'active-sessions' },
  'account#login-history': { section: 'security', anchor: 'login-history' },
  'account#workspace-appearance': { section: 'account' },
  // Tools, tokens and agents are one Connections list.
  'uploads#upload-tools': { section: 'integrations', anchor: 'connections' },
  'integrations#api-tokens': { section: 'integrations', anchor: 'connections' },
  'integrations#agents': { section: 'integrations', anchor: 'connections' },
  // Upload defaults are the first row of the profiles list.
  'uploads#upload-defaults': { section: 'uploads', anchor: 'upload-profiles' },
} as const satisfies PreferenceAnchorAliases<ProfileSection>

function readSectionAlias<T extends string>(
  value: string | string[] | undefined | null,
  sections: readonly T[],
  aliases?: PreferenceSectionAliases<T>
) {
  if (
    typeof value !== 'string' ||
    sections.includes(value as T) ||
    !aliases ||
    !Object.hasOwn(aliases, value)
  )
    return undefined
  const alias = aliases[value]
  return sections.includes(alias.section) ? alias : undefined
}

function readAnchorAlias<T extends string>(
  section: T,
  hash: string,
  sections: readonly T[],
  aliases?: PreferenceAnchorAliases<T>
) {
  const key = `${section}${hash}`
  if (hash.length < 2 || !aliases || !Object.hasOwn(aliases, key))
    return undefined
  const alias = aliases[key]
  return sections.includes(alias.section) ? alias : undefined
}

export function readPreferenceSection<T extends string>(
  value: string | string[] | undefined | null,
  sections: readonly T[],
  fallback: T,
  aliases?: PreferenceSectionAliases<T>
): T {
  return typeof value === 'string' && sections.includes(value as T)
    ? (value as T)
    : (readSectionAlias(value, sections, aliases)?.section ?? fallback)
}

/**
 * The section an address shows, and the address as it is written today. The
 * server never sees the fragment, so only the browser can follow a card that
 * moved to another section (`anchors`).
 */
export function resolvePreferenceUrl<T extends string>(
  input: URL,
  sections: readonly T[],
  fallback: T,
  aliases?: PreferenceSectionAliases<T>,
  anchors?: PreferenceAnchorAliases<T>
) {
  const url = new URL(input)
  const values = url.searchParams.getAll('section')
  // Match the server's rejection of repeated query parameters.
  const value = values.length > 1 ? values : values[0]
  const section = readPreferenceSection(value, sections, fallback, aliases)
  const alias = readSectionAlias(value, sections, aliases)
  if (alias) {
    url.searchParams.set('section', section)
    if (!url.hash && alias.anchor) url.hash = alias.anchor
  }
  const moved =
    values.length > 1
      ? undefined
      : readAnchorAlias(section, url.hash, sections, anchors)
  if (!moved) return { section, url }
  url.searchParams.set('section', moved.section)
  url.hash = moved.anchor ?? ''
  return { section: moved.section, url }
}
