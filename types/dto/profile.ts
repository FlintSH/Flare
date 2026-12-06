import { z } from 'zod'

import {
  accountEmailSchema,
  accountNameSchema,
  accountPasswordSchema,
} from '@/lib/users/account-policy'
import { vanityIdSchema } from '@/lib/users/public-id'

// No `image`: only POST /api/profile/avatar checks and stores an avatar, so
// an `image` field here is dropped like any other unknown field.
export const UpdateProfileSchema = z.object({
  name: accountNameSchema.optional(),
  email: accountEmailSchema.optional(),
  currentPassword: z.string().max(256).optional(),
  securityCode: z.string().max(80).optional(),
  newPassword: accountPasswordSchema.optional(),
  // Upload defaults: null follows the instance's default.
  randomizeFileUrls: z.boolean().nullable().optional(),
  defaultFileExpiration: z
    .enum(['DISABLED', 'HOUR', 'DAY', 'WEEK', 'MONTH'])
    .nullable()
    .optional(),
  defaultFileExpirationAction: z
    .enum(['DELETE', 'SET_PRIVATE'])
    .nullable()
    .optional(),
  defaultFileVisibility: z.enum(['PUBLIC', 'PRIVATE']).nullable().optional(),
  vanityId: vanityIdSchema.nullable().optional(),
})

export interface ProfileResponse {
  id: string
  name: string | null
  email: string | null
  image: string | null
  randomizeFileUrls: boolean | null
  vanityId: string | null
}
