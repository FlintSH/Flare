import { requireSession } from '@/lib/http/access'
import { routes } from '@/lib/http/route'
import { OCR_MODEL } from '@/lib/ocr/model'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { hasPermission } from '@/lib/permissions/catalog'
import { searchIndexLive } from '@/lib/search/activity'
import { VISUAL_MODEL } from '@/lib/search/visual/model'

const api = routes('/api/settings/search-index/live', {
  failure: { message: 'Internal server error' },
})

/**
 * What search indexing is doing this moment, for the live view in Settings.
 * Account names need `users.read` and file names `content.read`, as on the
 * status route. It never answers with what a file contains.
 */
export const GET = api(async (request) => {
  const { user } = await requireSession(
    request,
    ADMIN_PERMISSIONS.readSearchIndex
  )
  return searchIndexLive(
    {
      accounts: hasPermission(user, 'users.read'),
      files: hasPermission(user, 'content.read'),
    },
    { ocrModel: OCR_MODEL.id, visualModel: VISUAL_MODEL.id }
  )
})
