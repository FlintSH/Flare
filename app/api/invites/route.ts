import { HttpError } from '@/lib/http/errors'
import { inviteCreateSchema } from '@/lib/invites/policy'
import {
  createInvite,
  inviteListQuerySchema,
  listInvites,
} from '@/lib/invites/service'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { getUserAccess } from '@/lib/permissions/server'
import { generalLimiter, rateLimit } from '@/lib/security/rate-limit'
import { created, sessionRoutes } from '@/lib/utils/route-helpers'

const api = sessionRoutes('/api/invites', {
  failure: { message: 'Could not load invites' },
})

export const GET = api(
  async ({ request, user }) => {
    const parsed = inviteListQuerySchema.safeParse(
      Object.fromEntries(new URL(request.url).searchParams)
    )
    if (!parsed.success)
      throw new HttpError(400, 'Choose a valid scope, status, page, and limit')
    return listInvites(user.id, await getUserAccess(user.id), parsed.data)
  },
  { permission: ADMIN_PERMISSIONS.listInvites }
)

export const POST = api(
  async ({ user, body }) =>
    created({ invite: await createInvite(user.id, body) }),
  {
    before: (request) => rateLimit(request, generalLimiter),
    permission: ADMIN_PERMISSIONS.createInvite,
    schema: inviteCreateSchema,
    limit: 32 * 1024,
    invalid: (error) =>
      new HttpError(400, error.issues[0]?.message || 'Invalid invite', {
        body: { details: error.flatten() },
      }),
    failure: { message: 'Could not create the invite' },
  }
)
