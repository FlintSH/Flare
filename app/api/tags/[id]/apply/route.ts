import { tagRoutes } from '@/lib/tags/http'
import { applyTagToExistingFiles } from '@/lib/tags/service'
import { accountRoutes } from '@/lib/utils/route-helpers'

const api = accountRoutes<{ id: string }>('/api/tags/[id]/apply', tagRoutes)

export const POST = api(async ({ user, params: { id } }) => ({
  count: await applyTagToExistingFiles(user.id, id),
}))
