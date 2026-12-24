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

export function readPreferenceSection<T extends string>(
  value: string | string[] | undefined | null,
  sections: readonly T[],
  fallback: T
): T {
  return sections.includes(value as T) ? (value as T) : fallback
}
