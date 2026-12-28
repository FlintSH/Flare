import { OCR_MODEL } from '@/lib/ocr/model'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { namesVisibleTo } from '@/lib/permissions/catalog'
import { searchIndexLive } from '@/lib/search/activity'
import { VISUAL_MODEL } from '@/lib/search/visual/model'
import { sessionRoutes } from '@/lib/utils/route-helpers'

const api = sessionRoutes('/api/settings/search-index/live', {
  permission: ADMIN_PERMISSIONS.readSearchIndex,
})

/**
 * What search indexing is doing this moment, for the live view in Settings.
 * It never answers with what a file contains.
 */
export const GET = api(({ user }) =>
  searchIndexLive(namesVisibleTo(user), {
    ocrModel: OCR_MODEL.id,
    visualModel: VISUAL_MODEL.id,
  })
)
