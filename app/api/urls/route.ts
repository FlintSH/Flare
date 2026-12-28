import { preflight } from '@/lib/http/cors'
import { shortLinkInputSchema } from '@/lib/links/schema'
import { createShortLink, listOwnShortLinks } from '@/lib/links/service'
import { accountRoutes } from '@/lib/utils/route-helpers'

const api = accountRoutes('/api/urls', { envelope: 'api' })

export const POST = api(
  ({ user, body: { url, code } }) => createShortLink(user.id, url, code),
  { schema: shortLinkInputSchema }
)

export const GET = api(async ({ request, user }) => {
  // ?id= asks for one of the account's links (a link's sheet), not all:
  // exactly that id, so an empty or over-long one matches nothing.
  const id = new URL(request.url).searchParams.get('id')
  return {
    urls:
      id !== null && (!id || id.length > 64)
        ? []
        : await listOwnShortLinks(user.id, id ?? undefined),
  }
})

export const OPTIONS = preflight('token')
