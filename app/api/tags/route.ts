import { tagRoutes } from '@/lib/tags/http'
import { createTag, listTags } from '@/lib/tags/manage'
import { tagInputSchema } from '@/lib/tags/schema'
import { accountRoutes } from '@/lib/utils/route-helpers'

const api = accountRoutes('/api/tags', tagRoutes)

export const GET = api(({ user }) => listTags(user.id))

export const POST = api(({ user, body }) => createTag(user.id, body), {
  schema: tagInputSchema,
})
