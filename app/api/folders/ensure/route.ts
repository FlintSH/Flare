import { folderRoutes } from '@/lib/folders/http'
import { ensureFoldersInputSchema } from '@/lib/folders/schema'
import { ensureFolderPaths } from '@/lib/folders/service'
import { requireAccount } from '@/lib/http/access'
import { readJson } from '@/lib/http/request'
import { apiResponse } from '@/lib/http/response'
import { routes } from '@/lib/http/route'

const api = routes('/api/folders/ensure', folderRoutes)

export const POST = api(async (request) => {
  const user = await requireAccount(request)
  const input = await readJson(request, ensureFoldersInputSchema)
  return apiResponse(await ensureFolderPaths(user.id, input))
})
