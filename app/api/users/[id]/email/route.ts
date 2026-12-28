import { z } from 'zod'

import { emailRoutes } from '@/lib/email/http'
import { limitEmailRequest } from '@/lib/email/rate-limit'
import {
  USER_EMAIL_ACTIONS,
  userEmailAction,
  userEmailStatusFor,
} from '@/lib/email/user-actions'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { sessionRoutes } from '@/lib/utils/route-helpers'

const api = sessionRoutes<{ id: string }>('/api/users/[id]/email', {
  ...emailRoutes,
  permission: ADMIN_PERMISSIONS.manageUserEmail,
})

export const GET = api(({ params: { id } }) => userEmailStatusFor(id))

export const POST = api(
  ({ request, user: actor, params: { id }, body: { action } }) =>
    userEmailAction(actor.id, id, action, (recipient) =>
      limitEmailRequest(request, recipient)
    ),
  { schema: z.object({ action: z.enum(USER_EMAIL_ACTIONS) }) }
)
