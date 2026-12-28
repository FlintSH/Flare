import { HttpError } from '@/lib/http/errors'
import { revokeInvite } from '@/lib/invites/service'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { generalLimiter, rateLimit } from '@/lib/security/rate-limit'
import { sessionRoutes } from '@/lib/utils/route-helpers'

const api = sessionRoutes<{ id: string }>('/api/invites/[id]', {
  permission: ADMIN_PERMISSIONS.revokeInvite,
  failure: { message: 'Could not revoke the invite' },
})

export const DELETE = api(
  async ({ user, params: { id } }) => {
    if (!id || id.length > 128) throw new HttpError(404, 'Invite not found')
    return { invite: await revokeInvite(user.id, id) }
  },
  { before: (request) => rateLimit(request, generalLimiter) }
)
