/** Shared by the invite API and tests. Browser components should use `./rules`. */
import { z } from 'zod'

import { INVITE_NOTE_MAX } from './rules'

const noNullBytes = (value: string) => !value.includes('\0')
const NO_NULL_MESSAGE = 'Must not contain NUL bytes'

export const inviteCreateSchema = z.strictObject({
  note: z
    .string()
    .trim()
    .max(INVITE_NOTE_MAX)
    .refine(noNullBytes, NO_NULL_MESSAGE)
    .default(''),
  maxUses: z.number().int().min(1).max(1000).nullable().default(1),
  expiresInHours: z.number().int().min(1).max(8760).nullable().default(168),
  roleIds: z
    .array(z.string().min(1).max(128).refine(noNullBytes, NO_NULL_MESSAGE))
    .max(100)
    .default([]),
})
export type InviteCreateInput = z.infer<typeof inviteCreateSchema>
