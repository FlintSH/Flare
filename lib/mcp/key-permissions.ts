import type { Prisma } from '@prisma/client'

import type { Permission } from '@/lib/permissions/catalog'
import { EVERYONE_ROLE } from '@/lib/permissions/policy'

/**
 * The permissions that hold the keys to the instance: who administers it,
 * how people get in, and where account mail goes. No MCP call grants one to
 * anybody.
 */
export const KEY_PERMISSIONS = [
  'administrator',
  'settings.security',
  'settings.email',
] as const satisfies readonly Permission[]

/** Whether a role's stored permissions, or an account's resolved ones, hold a key permission. */
export function holdsKeyPermission(permissions: readonly string[]): boolean {
  return permissions.some((permission) =>
    (KEY_PERMISSIONS as readonly string[]).includes(permission)
  )
}

/** The key permissions a role edit adds; keeping one is not adding it. */
export function addedKeyPermissions(
  before: readonly string[],
  after: readonly string[]
): Permission[] {
  return KEY_PERMISSIONS.filter(
    (permission) => after.includes(permission) && !before.includes(permission)
  )
}

type Tx = Pick<Prisma.TransactionClient, 'role'>

/** Which roles hold a key permission. */
export type KeyHoldingRoles = {
  /** Everyone holds one, so every account does, new ones included. */
  everyone: boolean
  /** The other roles that hold one. */
  roleIds: ReadonlySet<string>
}

/** Every role that holds a key permission. Call with `lockRoleChanges` held. */
export async function keyHoldingRoles(tx: Tx): Promise<KeyHoldingRoles> {
  const roles = await tx.role.findMany({
    select: { id: true, permissions: true, systemKey: true },
  })
  const holding = roles.filter((role) => holdsKeyPermission(role.permissions))
  return {
    everyone: holding.some((role) => role.systemKey === EVERYONE_ROLE),
    roleIds: new Set(
      holding
        .filter((role) => role.systemKey !== EVERYONE_ROLE)
        .map((role) => role.id)
    ),
  }
}

/** Whether Everyone holds a key permission. Call with `lockRoleChanges` held. */
export const everyoneHoldsKey = async (tx: Tx) =>
  (await keyHoldingRoles(tx)).everyone

/**
 * Whether an invite or account with these roles would hold a key permission,
 * once Everyone's are added.
 */
export function grantsKey(
  holding: KeyHoldingRoles,
  roleIds: readonly string[]
): boolean {
  return holding.everyone || roleIds.some((id) => holding.roleIds.has(id))
}
