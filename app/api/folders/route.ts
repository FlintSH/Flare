import { folderRoutes } from '@/lib/folders/http'
import { folderInputSchema } from '@/lib/folders/schema'
import { createFolder, listFolders } from '@/lib/folders/service'
import { accountRoutes } from '@/lib/utils/route-helpers'

const api = accountRoutes('/api/folders', folderRoutes)

export const GET = api(({ user }) => listFolders(user.id))

export const POST = api(({ user, body }) => createFolder(user.id, body), {
  schema: folderInputSchema,
})
