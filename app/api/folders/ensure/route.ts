import { folderRoutes } from '@/lib/folders/http'
import { ensureFoldersInputSchema } from '@/lib/folders/schema'
import { ensureFolderPaths } from '@/lib/folders/service'
import { accountRoutes } from '@/lib/utils/route-helpers'

const api = accountRoutes('/api/folders/ensure', folderRoutes)

export const POST = api(({ user, body }) => ensureFolderPaths(user.id, body), {
  schema: ensureFoldersInputSchema,
})
