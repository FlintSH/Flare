import { z } from 'zod'

import { HttpError } from '@/lib/http/errors'
import { setEveryoneCanInvite } from '@/lib/invites/service'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { sessionRoutes } from '@/lib/utils/route-helpers'

const api = sessionRoutes('/api/settings/invites', {
  permission: ADMIN_PERMISSIONS.setEveryoneCanInvite,
  failure: { message: 'Could not update invite settings' },
  invalid: () =>
    new HttpError(400, 'Provide everyoneCanInvite as true or false'),
})

export const PUT = api(
  ({ user, body }) => setEveryoneCanInvite(user.id, body.everyoneCanInvite),
  {
    schema: z.strictObject({ everyoneCanInvite: z.boolean() }),
    limit: 32 * 1024,
  }
)
