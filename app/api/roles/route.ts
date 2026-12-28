import { readJson } from '@/lib/http/request'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { PERMISSION_GROUPS } from '@/lib/permissions/catalog'
import { createRole, listRoles } from '@/lib/permissions/roles'
import { created, sessionRoutes } from '@/lib/utils/route-helpers'

const api = sessionRoutes('/api/roles')

export const GET = api(
  async () => ({
    roles: await listRoles(),
    permissionGroups: PERMISSION_GROUPS,
  }),
  { permission: ADMIN_PERMISSIONS.listRoles }
)

export const POST = api(
  async ({ request, user }) =>
    created(
      await createRole(user.id, await readJson(request, { limit: 32 * 1024 }))
    ),
  {
    permission: ADMIN_PERMISSIONS.manageRoles,
    failure: { message: 'Failed to create role' },
  }
)
