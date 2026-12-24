import type { RoleSummary } from '@/lib/permissions/catalog'

import {
  type AccountQueryOptions,
  useAccountQuery,
} from '@/hooks/use-account-query'

/** A role as `GET /api/roles` lists it. */
export type ListedRole = RoleSummary & { memberCount: number }
type RolesAnswer = { roles: ListedRole[] }

export function useRoles(
  options: Pick<AccountQueryOptions<RolesAnswer>, 'enabled' | 'retry'> = {}
) {
  return useAccountQuery<RolesAnswer>('roles', '/api/roles', {
    fallback: 'Couldn’t load roles. Try again.',
    ...options,
  })
}
