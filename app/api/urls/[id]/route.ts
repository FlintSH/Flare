import { preflight } from '@/lib/http/cors'
import { shortLinkUpdateSchema } from '@/lib/links/schema'
import { deleteOwnShortLink, updateOwnShortLink } from '@/lib/links/service'
import { accountRoutes, noContent } from '@/lib/utils/route-helpers'

const api = accountRoutes<{ id: string }>('/api/urls/[id]', { envelope: 'api' })

/** A new destination; the code and its clicks stay. */
export const PATCH = api(
  ({ user, params: { id }, body: { url } }) =>
    updateOwnShortLink(user.id, id, url),
  { schema: shortLinkUpdateSchema }
)

export const DELETE = api(async ({ user, params: { id } }) => {
  await deleteOwnShortLink(user.id, id)
  return noContent()
})

export const OPTIONS = preflight('token')
