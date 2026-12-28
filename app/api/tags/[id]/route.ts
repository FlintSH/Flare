import { confirmedFileCount } from '@/lib/library/delete-files'
import { tagRoutes } from '@/lib/tags/http'
import { deleteTag, updateTag } from '@/lib/tags/manage'
import { tagInputSchema } from '@/lib/tags/schema'
import { accountRoutes } from '@/lib/utils/route-helpers'

const api = accountRoutes<{ id: string }>('/api/tags/[id]', tagRoutes)

export const PATCH = api(
  ({ user, params: { id }, body }) => updateTag(user.id, id, body),
  { schema: tagInputSchema }
)

export const DELETE = api(async ({ request, user, params: { id } }) => {
  await deleteTag(user.id, id, confirmedFileCount(request, user))
  return { deleted: true }
})
