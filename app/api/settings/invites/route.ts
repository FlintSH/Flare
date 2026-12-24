import { z } from 'zod'

import { requireSession } from '@/lib/http/access'
import { HttpError } from '@/lib/http/errors'
import { readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import { setEveryoneCanInvite } from '@/lib/invites/service'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'

const policySchema = z.strictObject({ everyoneCanInvite: z.boolean() })

const api = routes('/api/settings/invites', {
  failure: { message: 'Internal server error' },
})

export const PUT = api(
  async (request) => {
    const { user } = await requireSession(
      request,
      ADMIN_PERMISSIONS.setEveryoneCanInvite
    )
    const parsed = policySchema.safeParse(
      await readJson(request, { limit: 32 * 1024 })
    )
    if (!parsed.success)
      throw new HttpError(400, 'Provide everyoneCanInvite as true or false')
    return setEveryoneCanInvite(user.id, parsed.data.everyoneCanInvite)
  },
  { failure: { message: 'Could not update invite settings' } }
)
