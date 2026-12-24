import type { ProfileResponse, UpdateProfileSchema } from '@/types/dto/profile'
import type { z } from 'zod'

import { apiRequest } from '@/lib/client/request'

/** The fields `PUT /api/profile` accepts. */
export type ProfilePatch = z.input<typeof UpdateProfileSchema>

export function updateProfile(patch: ProfilePatch, fallback?: string) {
  return apiRequest<ProfileResponse>('/api/profile', {
    method: 'PUT',
    body: patch,
    fallback,
  })
}

/** Makes a profile (or none) the account's default upload profile. */
export function setDefaultProfile(
  profileId: string | null,
  fallback = 'Your default profile couldn’t be changed.'
) {
  return apiRequest('/api/upload-profiles/default', {
    method: 'PUT',
    body: { profileId },
    fallback,
  })
}
