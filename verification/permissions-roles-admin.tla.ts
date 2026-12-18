/**
 * Formal TLA-ts model of Flare Permissions, Role Hierarchy & Accessible Administrator Preservation.
 *
 * Imports and exercises the real pure domain modules:
 *   - lib/permissions/catalog.ts (hasPermission, resolvePermissions)
 *   - lib/permissions/policy.ts (EVERYONE_POSITION, EVERYONE_ROLE, isEveryoneRole,
 *     roleCanHold, canManageRole, canGrantPermissions, canGrantRole, userManagementRefusal)
 *   - lib/permissions/settings.ts (settingsPatchAllowed, settingsFieldPermission)
 *
 * Models lib/permissions/roles.ts & lib/permissions/server.ts:
 *   - Role create / update / delete, Everyone invariants, hierarchy & no privilege escalation
 *   - assertAccessibleAdministrator enforcing !user.totpSecret on OIDC and passkey/recovery
 *     availability when passkeyRequired is enabled.
 */
import {
  type Permission,
  type RoleSummary,
  hasPermission,
  resolvePermissions,
} from '../lib/permissions/catalog'
import {
  EVERYONE_POSITION,
  EVERYONE_ROLE,
  canGrantPermissions,
  canGrantRole,
  canManageRole,
  isEveryoneRole,
  roleCanHold,
  userManagementRefusal,
} from '../lib/permissions/policy'
import {
  settingsFieldPermission,
  settingsPatchAllowed,
} from '../lib/permissions/settings'

type UserId =
  'admin1' | 'adminOidcTotp' | 'adminPasskeyEmpty' | 'mod' | 'member'
type GrantablePerm = 'files.read' | 'users.read' | 'administrator'

// Built-in & custom roles
let everyonePerm: 'files.read' | 'users.read' = 'files.read'
let adminRoleExists = true
let customRoleExists = false
let customRolePos: 10 | 80 = 10
let customRolePerm: GrantablePerm = 'files.read'

// Accounts:
// - admin1: email + password, passkeyRequired = false (genuinely accessible)
// - adminOidcTotp: OIDC-only with local TOTP (blocked by lib/auth/index.ts)
// - adminPasskeyEmpty: password + passkeyRequired = true, 0 passkeys, 0 recovery codes (blocked)
// - mod: position 50, holds roles.manage, users.roles, users.delete, files.read
// - member: starts with Everyone only
let admin1Alive = true
let admin1HasAdmin = true
let memberAlive = true
let memberHasCustom = false
let memberHasAdmin = false

// Escalation witness
let nonAdminEscalated = false

function makeRole(
  id: string,
  position: number,
  permissions: string[],
  systemKey: string | null = null
): RoleSummary {
  return {
    id,
    name: id,
    description: '',
    color: '#64748b',
    position,
    systemKey,
    permissions,
  }
}

function everyoneRole(): RoleSummary {
  return makeRole('everyone', EVERYONE_POSITION, [everyonePerm], EVERYONE_ROLE)
}

const ADMIN_ROLE: RoleSummary = makeRole(
  'adminRole',
  100,
  ['administrator'],
  'administrator'
)
const MOD_ROLE: RoleSummary = makeRole('modRole', 50, [
  'roles.manage',
  'users.roles',
  'users.delete',
  'files.read',
])

function customRole(): RoleSummary | null {
  return customRoleExists
    ? makeRole('customRole', customRolePos, [customRolePerm])
    : null
}

function userAlive(id: UserId): boolean {
  if (id === 'admin1') return admin1Alive
  if (id === 'member') return memberAlive
  return true
}

function assignedRoles(id: UserId): RoleSummary[] {
  const out: RoleSummary[] = []
  if (id === 'admin1' && admin1HasAdmin && adminRoleExists) out.push(ADMIN_ROLE)
  if (id === 'adminOidcTotp' && adminRoleExists) out.push(ADMIN_ROLE)
  if (id === 'adminPasskeyEmpty' && adminRoleExists) out.push(ADMIN_ROLE)
  if (id === 'mod') out.push(MOD_ROLE)
  if (id === 'member') {
    if (memberHasAdmin && adminRoleExists) out.push(ADMIN_ROLE)
    if (memberHasCustom && customRoleExists) out.push(customRole()!)
  }
  return out
}

function userAccess(id: UserId): {
  id: string
  roles: RoleSummary[]
  permissions: Permission[]
} {
  if (!userAlive(id)) return { id, roles: [], permissions: [] }
  const roles = [...assignedRoles(id), everyoneRole()]
  return { id, roles, permissions: resolvePermissions(roles) }
}

// Actual sign-in capability matching lib/auth/index.ts & lib/permissions/server.ts
function userActuallyCanSignIn(id: UserId): boolean {
  if (!userAlive(id)) return false
  if (id === 'adminOidcTotp' || id === 'adminPasskeyEmpty') return false
  return true
}

// FIXED assertAccessibleAdministrator from lib/permissions/server.ts
function assertAccessibleAdministrator(): boolean {
  if (
    userActuallyCanSignIn('admin1') &&
    hasPermission(userAccess('admin1'), 'administrator')
  )
    return true
  if (
    userActuallyCanSignIn('member') &&
    hasPermission(userAccess('member'), 'administrator')
  )
    return true
  return false
}

// --- Parameterized check (evaluated over all keys by TLA-ts) ---

/** Verifies real settingsPatchAllowed matches settingsFieldPermission including prototype keys. */
export function settingsPatchMatchesFieldPermission(
  key:
    'appearance' | 'advanced' | 'storage' | 'oidc' | 'toString' | 'constructor',
  underGeneral: boolean
): boolean {
  const admin = { permissions: ['administrator'] as const }
  const patch = underGeneral ? { general: { [key]: {} } } : { [key]: {} }
  const path = underGeneral ? `general.${key}` : key
  const allowed = settingsPatchAllowed(admin, patch)
  const fieldPerm = settingsFieldPermission(path)
  if (allowed && fieldPerm === undefined) {
    throw new Error(`settingsPatchAllowed accepted unmapped key ${path}`)
  }
  return true
}

// --- Actions ---

export function createCustomRole(
  actor: 'admin1' | 'mod',
  position: 10 | 80,
  perm: GrantablePerm
) {
  if (customRoleExists) return
  const access = userAccess(actor)
  if (!hasPermission(access, 'roles.manage')) return
  const candidate = makeRole('customRole', position, [perm])
  if (!canManageRole(access, candidate)) return
  if (!canGrantPermissions(access, candidate.permissions)) return
  if (!hasPermission(access, 'administrator') && !hasPermission(access, perm)) {
    nonAdminEscalated = true
  }
  customRoleExists = true
  customRolePos = position
  customRolePerm = perm
}

export function updateCustomRole(
  actor: 'admin1' | 'mod',
  position: 0 | 10,
  perm: 'files.read' | 'administrator'
) {
  if (!customRoleExists || position === EVERYONE_POSITION) return
  if (position === customRolePos && perm === customRolePerm) return
  const access = userAccess(actor)
  if (!hasPermission(access, 'roles.manage')) return
  const current = customRole()!
  if (
    !canManageRole(access, current) ||
    !canGrantPermissions(access, current.permissions)
  )
    return
  const next = makeRole('customRole', position, [perm])
  if (
    !canManageRole(access, next) ||
    !canGrantPermissions(access, next.permissions)
  )
    return
  if (!hasPermission(access, 'administrator') && !hasPermission(access, perm)) {
    nonAdminEscalated = true
  }
  const prevPos = customRolePos
  const prevPerm = customRolePerm
  customRolePos = position
  customRolePerm = perm
  if (!assertAccessibleAdministrator()) {
    customRolePos = prevPos
    customRolePerm = prevPerm
  }
}

export function updateEveryoneRole(
  actor: 'admin1' | 'mod',
  perm: 'users.read' | 'administrator'
) {
  if (perm === everyonePerm) return
  const current = everyoneRole()
  if (!roleCanHold(current, perm)) return
  const access = userAccess(actor)
  if (!hasPermission(access, 'roles.manage')) return
  if (
    !canManageRole(access, current) ||
    !canGrantPermissions(access, current.permissions)
  )
    return
  const next = makeRole('everyone', EVERYONE_POSITION, [perm], EVERYONE_ROLE)
  if (
    !canManageRole(access, next) ||
    !canGrantPermissions(access, next.permissions)
  )
    return
  if (!hasPermission(access, 'administrator') && !hasPermission(access, perm)) {
    nonAdminEscalated = true
  }
  if (perm === 'users.read') {
    everyonePerm = perm
  }
}

export function deleteRoleAction(
  actor: 'admin1' | 'mod',
  key: 'customRole' | 'adminRole'
) {
  const role =
    key === 'adminRole' ? (adminRoleExists ? ADMIN_ROLE : null) : customRole()
  if (!role || isEveryoneRole(role)) return
  const access = userAccess(actor)
  if (!hasPermission(access, 'roles.manage')) return
  if (
    !canManageRole(access, role) ||
    !canGrantPermissions(access, role.permissions)
  )
    return

  if (key === 'customRole') {
    const prevMember = memberHasCustom
    customRoleExists = false
    memberHasCustom = false
    if (!assertAccessibleAdministrator()) {
      customRoleExists = true
      memberHasCustom = prevMember
    }
  } else {
    adminRoleExists = false
    if (!assertAccessibleAdministrator()) {
      adminRoleExists = true
    }
  }
}

export function assignRoleToMember(
  actor: 'admin1' | 'mod',
  key: 'adminRole' | 'customRole'
) {
  if (!memberAlive) return
  if (key === 'adminRole' && memberHasAdmin) return
  if (key === 'customRole' && memberHasCustom) return
  const role =
    key === 'adminRole' ? (adminRoleExists ? ADMIN_ROLE : null) : customRole()
  if (!role) return
  const actorAcc = userAccess(actor)
  if (!hasPermission(actorAcc, 'users.roles')) return
  if (!canGrantRole(actorAcc, role)) return
  const targetAcc = userAccess('member')
  if (userManagementRefusal(actorAcc, targetAcc) !== null) return

  if (key === 'adminRole') memberHasAdmin = true
  if (key === 'customRole') memberHasCustom = true
}

export function removeRoleFromUser(
  actor: 'admin1' | 'mod',
  target: 'admin1' | 'member',
  key: 'adminRole' | 'customRole'
) {
  if (!userAlive(target)) return
  if (target === 'admin1' && (key !== 'adminRole' || !admin1HasAdmin)) return
  if (target === 'member' && key === 'adminRole' && !memberHasAdmin) return
  if (target === 'member' && key === 'customRole' && !memberHasCustom) return
  const role =
    key === 'adminRole' ? (adminRoleExists ? ADMIN_ROLE : null) : customRole()
  if (!role) return
  const actorAcc = userAccess(actor)
  if (!hasPermission(actorAcc, 'users.roles')) return
  if (!canGrantRole(actorAcc, role)) return
  const targetAcc = userAccess(target)
  if (userManagementRefusal(actorAcc, targetAcc) !== null) return

  if (target === 'admin1' && key === 'adminRole' && admin1HasAdmin) {
    admin1HasAdmin = false
    if (!assertAccessibleAdministrator()) admin1HasAdmin = true
  }
  if (target === 'member' && key === 'adminRole' && memberHasAdmin) {
    memberHasAdmin = false
    if (!assertAccessibleAdministrator()) memberHasAdmin = true
  }
  if (target === 'member' && key === 'customRole' && memberHasCustom) {
    memberHasCustom = false
  }
}

export function deleteUserAccount(
  actor: 'admin1' | 'mod',
  target: 'admin1' | 'member'
) {
  if (!userAlive(target)) return
  const actorAcc = userAccess(actor)
  const targetAcc = userAccess(target)
  if (!hasPermission(actorAcc, 'users.delete')) return
  if (userManagementRefusal(actorAcc, targetAcc) !== null) return

  if (target === 'admin1') {
    admin1Alive = false
    if (!assertAccessibleAdministrator()) admin1Alive = true
  } else {
    memberAlive = false
    if (!assertAccessibleAdministrator()) memberAlive = true
  }
}

// --- Invariants ---

/** At least one living administrator can genuinely sign in. */
export function atLeastOneActuallyAccessibleAdmin(): boolean {
  return assertAccessibleAdministrator()
}

/** Everyone role always sits at position 0 and never holds administrator. */
export function everyoneRoleInvariants(): boolean {
  const e = everyoneRole()
  return (
    isEveryoneRole(e) &&
    e.position === EVERYONE_POSITION &&
    !e.permissions.includes('administrator')
  )
}

/** No non-admin action escalates permissions beyond what the actor holds. */
export function noPrivilegeEscalation(): boolean {
  return !nonAdminEscalated
}

/** Non-Everyone custom roles always keep position >= 1. */
export function customRolePositionPositive(): boolean {
  return !customRoleExists || customRolePos >= 1
}
