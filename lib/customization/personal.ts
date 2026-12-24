import { savePreference } from '@/lib/users/preferences'

import type { PersonalAppearance } from './schema'

/** Saves an account's own theme mode, beside its other preferences. */
export async function savePersonalAppearance(
  userId: string,
  preference: PersonalAppearance
): Promise<PersonalAppearance> {
  await savePreference(userId, 'customization', preference)
  return preference
}
