import { apiRequest } from '@/lib/client/request'
import { type RoleSummary, hasPermission } from '@/lib/permissions/catalog'
import {
  type Access,
  ROLE_DEFAULTS,
  ROLE_LIMITS,
  canGrantRole,
  canManageRole,
  highestRolePosition,
  isEveryoneRole,
} from '@/lib/permissions/policy'

import type { ListedRole as Role } from '@/hooks/use-roles'

import type { Person } from './people'

export type Draft = {
  name: string
  description: string
  color: string
  position: number
  permissions: string[]
}
export const blank: Draft = { name: '', ...ROLE_DEFAULTS, permissions: [] }

/** The draft with the permissions switched on or off. */
export function withPermissions(
  draft: Draft,
  keys: readonly string[],
  enabled: boolean
): Draft {
  const changed = new Set(keys)
  return {
    ...draft,
    permissions: enabled
      ? [...new Set([...draft.permissions, ...keys])]
      : draft.permissions.filter((key) => !changed.has(key)),
  }
}

/**
 * Saves the draft as a new role, or over the role `id` names, and answers
 * with the saved role's id when the server gave one.
 */
export async function saveRole(
  id: string | null,
  isEveryone: boolean,
  draft: Draft
) {
  // Everyone keeps its name and position.
  const body = isEveryone
    ? {
        description: draft.description,
        color: draft.color,
        permissions: draft.permissions,
      }
    : draft
  const result = await apiRequest<{ id?: string; role?: { id: string } }>(
    id ? `/api/roles/${id}` : '/api/roles',
    {
      method: id ? 'PATCH' : 'POST',
      body,
      fallback: 'Could not save this role.',
    }
  )
  return id || result.role?.id || result.id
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

/** Whether the actor may make a new role: wherever a role is picked, too. */
export function canCreateRole(actor: Access | null | undefined) {
  return hasPermission(actor, 'roles.manage') && canEditRole(actor, undefined)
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

/**
 * Why the actor can't add people to the role or take them out of it, or null
 * when they can. The server decides again for each person.
 */
export function membershipRefusal(
  actor: Access | null | undefined,
  role: Pick<RoleSummary, 'position' | 'permissions' | 'systemKey'>
): string | null {
  if (!hasPermission(actor, 'users.roles'))
    return 'Your roles do not allow assigning roles.'
  if (!canGrantRole(actor, role))
    return 'You can only assign roles below your highest role, with permissions you have.'
  return null
}

/**
 * The roles to save for an account so that it holds `roleId` or no longer
 * does. Everyone is never sent: it applies on its own.
 */
export function roleIdsWith(
  roles: readonly Pick<RoleSummary, 'id' | 'systemKey'>[],
  roleId: string,
  member: boolean
): string[] {
  const others = roles
    .filter((role) => !isEveryoneRole(role) && role.id !== roleId)
    .map((role) => role.id)
  return member ? [...others, roleId] : others
}

const MEMBERSHIP_FAILED = 'Please try again.'

/** The roles the account holds now, found by its email, which only it has. */
async function currentRoles(person: Pick<Person, 'id' | 'email'>) {
  const found = await apiRequest<{ data?: Person[] }>(
    `/api/users?${new URLSearchParams({ search: person.email, page: '1', limit: '100' })}`,
    { whole: true, fallback: MEMBERSHIP_FAILED }
  )
  return found.data?.find((account) => account.id === person.id)?.roles
}

/**
 * Saves that the account holds the role, or no longer does. It starts from
 * the roles the account holds now, not the ones a list read earlier, so it
 * never undoes what someone else changed since. Answers null once saved, or
 * why it wasn't.
 */
export async function saveMembership(
  person: Pick<Person, 'id' | 'email'>,
  roleId: string,
  member: boolean
): Promise<string | null> {
  try {
    const held = await currentRoles(person)
    // Deleted, or its email changed, since the list was read.
    if (!held) return MEMBERSHIP_FAILED
    await apiRequest('/api/users', {
      method: 'PUT',
      body: { id: person.id, roleIds: roleIdsWith(held, roleId, member) },
      fallback: MEMBERSHIP_FAILED,
    })
    return null
  } catch (error) {
    return error instanceof Error ? error.message : MEMBERSHIP_FAILED
  }
}
