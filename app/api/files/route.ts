import { fileListPageJson } from '@/lib/files/list'
import { requireAccount } from '@/lib/http/access'
import { preflight } from '@/lib/http/cors'
import { apiResponse, rawJsonResponse } from '@/lib/http/response'
import { routes } from '@/lib/http/route'
import { directUpload } from '@/lib/uploads/direct'
import { uploadRoutes } from '@/lib/uploads/http'
import { authorizeUploadRequest } from '@/lib/uploads/rate-limit'

const api = routes('/api/files', uploadRoutes)

export const POST = api(async (request) => {
  const user = await authorizeUploadRequest(request)
  return apiResponse(await directUpload(request, user))
})

export const GET = api(
  async (request) => {
    const user = await requireAccount(request)
    const json = await fileListPageJson(
      user.id,
      new URL(request.url).searchParams,
      user.urlId
    )
    return rawJsonResponse(json)
  },
  {
    envelope: 'api',
    failure: { message: 'Failed to fetch files' },
  }
)

export const OPTIONS = preflight('token')
