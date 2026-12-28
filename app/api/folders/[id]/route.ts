import { folderRoutes } from '@/lib/folders/http'
import { folderUpdateSchema } from '@/lib/folders/schema'
import { deleteFolder, updateFolder } from '@/lib/folders/service'
import { HttpError } from '@/lib/http/errors'
import { confirmedFolderContents } from '@/lib/library/delete-files'
import { hasPermission } from '@/lib/permissions/catalog'
import { accountRoutes } from '@/lib/utils/route-helpers'

const api = accountRoutes<{ id: string }>('/api/folders/[id]', folderRoutes)

export const PATCH = api(
  ({ user, params: { id }, body }) => {
    if (body.sharing !== undefined && !hasPermission(user, 'folders.share'))
      throw new HttpError(403, 'You do not have permission to share folders.')
    return updateFolder(user.id, id, body)
  },
  { schema: folderUpdateSchema }
)

export const DELETE = api(async ({ request, user, params: { id } }) => {
  await deleteFolder(user.id, id, confirmedFolderContents(request, user))
  return { deleted: true }
})
