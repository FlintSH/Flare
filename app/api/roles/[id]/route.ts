import { readJson } from '@/lib/http/request'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { deleteRole, updateRole } from '@/lib/permissions/roles'
import { sessionRoutes } from '@/lib/utils/route-helpers'

const api = sessionRoutes<{ id: string }>('/api/roles/[id]', {
  permission: ADMIN_PERMISSIONS.manageRoles,
  failure: { message: 'Failed to update role' },
})

export const PATCH = api(async ({ request, user, params: { id } }) =>
  updateRole(user.id, id, await readJson(request, { limit: 32 * 1024 }))
)

export const DELETE = api(
  async ({ user, params: { id } }) => {
    await deleteRole(user.id, id)
    return { success: true }
  },
  { failure: { message: 'Failed to delete role' } }
)
