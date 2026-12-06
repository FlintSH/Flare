'use client'

import { useSession } from 'next-auth/react'

import { useSwitchedOff } from '@/components/providers/switched-off'

import { type Permission, hasPermission } from '@/lib/permissions/catalog'

/**
 * The signed-in account and what it may do here. A permission whose feature
 * the instance turned off reads as missing, administrators included, so
 * controls that would make something new disappear.
 */
export function usePermissions() {
  const { data: session } = useSession()
  const switchedOff = useSwitchedOff()
  const user =
    session?.user && switchedOff.length
      ? { ...session.user, switchedOff }
      : session?.user
  return {
    user,
    can: (permission: Permission) => hasPermission(user, permission),
  }
}
