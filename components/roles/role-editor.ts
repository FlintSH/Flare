import { hasPermission } from '@/lib/permissions/catalog'
import {
  type Access,
  ROLE_DEFAULTS,
  ROLE_LIMITS,
  type RoleLimitFields,
  canManageRole,
  highestRolePosition,
} from '@/lib/permissions/policy'

import type { ListedRole as Role } from '@/hooks/use-roles'

export type Draft = RoleLimitFields & {
  name: string
  description: string
  color: string
  position: number
  permissions: string[]
}
export const blank: Draft = {
  name: '',
  ...ROLE_DEFAULTS,
  permissions: [],
  maxUploadMb: null,
  storageQuotaMb: null,
  unlimitedStorage: false,
}

/**
 * Whether the actor may edit the role in the editor. A new role is judged as
 * it starts, not by its unsaved draft, so a position typed out of reach
 * can't lock the field that corrects it.
 */
export function canEditRole(
  actor: Access | null | undefined,
  selected: Role | undefined
) {
  return canManageRole(actor, selected ?? blank)
}

/**
 * The highest position the actor may give a role: one below their own
 * highest role, unless they're an administrator.
 */
export function maxRolePosition(actor: Access | null | undefined) {
  return hasPermission(actor, 'administrator')
    ? ROLE_LIMITS.position.max
    : Math.max(ROLE_LIMITS.position.min, highestRolePosition(actor) - 1)
}

/** Why a role can't be saved at this position, or null when it can. */
export function rolePositionProblem(
  actor: Access | null | undefined,
  position: number
) {
  const { min } = ROLE_LIMITS.position
  const max = maxRolePosition(actor)
  if (Number.isInteger(position) && position >= min && position <= max)
    return null
  return hasPermission(actor, 'administrator')
    ? `Use a whole number from ${min} to ${max.toLocaleString()}.`
    : `Use a whole number from ${min} to ${max.toLocaleString()}, below your highest role.`
}
