import { describe, expect, it } from 'vitest'

import {
  blank,
  canCreateRole,
  canEditRole,
  maxRolePosition,
  membershipRefusal,
  roleIdsWith,
  rolePositionProblem,
  withPermissions,
} from '@/components/roles/role-editor'

import { type Access, EVERYONE_ROLE } from '@/lib/permissions/policy'

const manager: Access = {
  roles: [{ position: 5 }],
  permissions: ['roles.manage', 'files.read'],
}
const administrator: Access = {
  roles: [{ position: 100 }],
  permissions: ['administrator'],
}
const role = (position: number, permissions: string[] = []) => ({
  id: `role-${position}`,
  name: `Role ${position}`,
  description: '',
  color: '#64748b',
  position,
  permissions,
  systemKey: null,
  memberCount: 0,
})

describe('role editor', () => {
  it('judges a new role as it starts, so its draft never locks the editor', () => {
    expect(canEditRole(manager, undefined)).toBe(true)
    expect(
      canEditRole({ roles: [{ position: 1 }], permissions: [] }, undefined)
    ).toBe(false)
  })

  it('judges a saved role by what is stored', () => {
    expect(canEditRole(manager, role(4))).toBe(true)
    expect(canEditRole(manager, role(5))).toBe(false)
    expect(canEditRole(manager, role(1, ['administrator']))).toBe(false)
    expect(canEditRole(administrator, role(100, ['administrator']))).toBe(true)
  })

  it('explains on the position field which positions can be saved', () => {
    expect(maxRolePosition(manager)).toBe(4)
    expect(rolePositionProblem(manager, 4)).toBeNull()
    for (const position of [5, 9, 0, 2.5, Number.NaN])
      expect(rolePositionProblem(manager, position)).toBe(
        'Use a whole number from 1 to 4, below your highest role.'
      )
    expect(maxRolePosition(administrator)).toBe(1_000_000)
    expect(rolePositionProblem(administrator, 1_000_000)).toBeNull()
    expect(rolePositionProblem(administrator, 1_000_001)).toMatch(
      /^Use a whole number from 1 to 1\D?000\D?000\.$/
    )
  })

  it('offers a new role only to someone who can save one', () => {
    expect(canCreateRole(manager)).toBe(true)
    expect(canCreateRole(administrator)).toBe(true)
    // Assigning roles isn't making them.
    expect(
      canCreateRole({ roles: [{ position: 5 }], permissions: ['users.roles'] })
    ).toBe(false)
    expect(canCreateRole(null)).toBe(false)
  })

  it('switches permissions on and off without repeating or dropping others', () => {
    const draft = { ...blank, permissions: ['files.read'] }
    expect(
      withPermissions(draft, ['files.read', 'users.read'], true).permissions
    ).toEqual(['files.read', 'users.read'])
    expect(
      withPermissions(
        { ...draft, permissions: ['files.read', 'users.read'] },
        ['users.read'],
        false
      ).permissions
    ).toEqual(['files.read'])
    expect(draft.permissions).toEqual(['files.read'])
  })

  it('says why someone cannot change who holds a role', () => {
    const assigner: Access = {
      roles: [{ position: 5 }],
      permissions: ['users.roles', 'files.read'],
    }
    expect(membershipRefusal(assigner, role(4, ['files.read']))).toBeNull()
    expect(membershipRefusal(administrator, role(100, ['administrator']))).toBe(
      null
    )
    expect(membershipRefusal(manager, role(4))).toBe(
      'Your roles do not allow assigning roles.'
    )
    // At their own position, or holding a permission they lack.
    for (const out of [role(5), role(4, ['users.delete'])])
      expect(membershipRefusal(assigner, out)).toBe(
        'You can only assign roles below your highest role, with permissions you have.'
      )
  })

  it('adds or removes one role and leaves the others, never sending Everyone', () => {
    const held = [
      { id: 'everyone', systemKey: EVERYONE_ROLE },
      { id: 'editor', systemKey: null },
      { id: 'support', systemKey: null },
    ]
    expect(roleIdsWith(held, 'auditor', true)).toEqual([
      'editor',
      'support',
      'auditor',
    ])
    expect(roleIdsWith(held, 'editor', true)).toEqual(['support', 'editor'])
    expect(roleIdsWith(held, 'editor', false)).toEqual(['support'])
    expect(roleIdsWith(held, 'missing', false)).toEqual(['editor', 'support'])
    expect(roleIdsWith([], 'auditor', false)).toEqual([])
  })
})
