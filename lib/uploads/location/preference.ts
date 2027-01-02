import * as z from 'zod'

import { prisma } from '@/lib/database/prisma'
import { savePreference } from '@/lib/users/preferences'

export const uploadPreferencesSchema = z.strictObject({
  removeLocation: z.boolean(),
})
type UploadPreferences = z.infer<typeof uploadPreferencesSchema>

/** What an account chose for all its uploads. Locations go unless it said no. */
export function readUploadPreferences(preferences: unknown): UploadPreferences {
  const saved = uploadPreferencesSchema.safeParse(
    (preferences as { uploads?: unknown } | null | undefined)?.uploads
  )
  return saved.success ? saved.data : { removeLocation: true }
}

export async function saveUploadPreferences(
  userId: string,
  value: UploadPreferences
) {
  await savePreference(userId, 'uploads', value)
  return value
}

export async function removesLocation(userId: string): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { preferences: true },
  })
  return readUploadPreferences(user?.preferences).removeLocation
}
