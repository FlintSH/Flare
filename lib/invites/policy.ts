/** Shared by the invite API and tests. Browser components should use `./rules`. */
import { z } from 'zod'

import {
  DEFAULT_INVITE_LIMITS,
  INVITE_EXPIRY_OPTIONS,
  INVITE_LINK_MESSAGES,
  INVITE_NOTE_MAX,
  INVITE_USE_OPTIONS,
  type InviteLimits,
  type InviteLinkStatus,
  type InvitePolicyView,
  type InviteStatus,
  type InviteView,
  MAX_ACTIVE_INVITES,
  describeUses,
  expiryOptionsFor,
  inviteStatus,
  inviteUrl,
  usesOptionsFor,
} from './rules'

export {
  DEFAULT_INVITE_LIMITS,
  INVITE_EXPIRY_OPTIONS,
  INVITE_LINK_MESSAGES,
  INVITE_NOTE_MAX,
  INVITE_USE_OPTIONS,
  type InviteLimits,
  type InviteLinkStatus,
  type InvitePolicyView,
  type InviteStatus,
  type InviteView,
  MAX_ACTIVE_INVITES,
  describeUses,
  expiryOptionsFor,
  inviteStatus,
  inviteUrl,
  usesOptionsFor,
}

export const inviteCreateSchema = z.strictObject({
  note: z.string().trim().max(INVITE_NOTE_MAX).default(''),
  maxUses: z.number().int().min(1).max(1000).nullable().default(1),
  expiresInHours: z.number().int().min(1).max(8760).nullable().default(168),
  roleIds: z.array(z.string().min(1).max(128)).max(100).default([]),
})
export type InviteCreateInput = z.infer<typeof inviteCreateSchema>
