import { requireAccount } from '@/lib/http/access'
import { readJson } from '@/lib/http/request'
import { apiResponse } from '@/lib/http/response'
import { routes } from '@/lib/http/route'
import { confirmedFileCount } from '@/lib/library/delete-files'
import { tagRoutes } from '@/lib/tags/http'
import { deleteTag, updateTag } from '@/lib/tags/manage'
import { tagInputSchema } from '@/lib/tags/schema'

type Context = { params: Promise<{ id: string }> }

const api = routes('/api/tags/[id]', tagRoutes)

export const PATCH = api(async (request, { params }: Context) => {
  const user = await requireAccount(request)
  const [{ id }, input] = await Promise.all([
    params,
    readJson(request, tagInputSchema),
  ])
  return apiResponse(await updateTag(user.id, id, input))
})

export const DELETE = api(async (request, { params }: Context) => {
  const user = await requireAccount(request)
  const { id } = await params
  await deleteTag(user.id, id, confirmedFileCount(request, user))
  return apiResponse({ deleted: true })
})
