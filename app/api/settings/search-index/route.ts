import { requireSession } from '@/lib/http/access'
import { routes } from '@/lib/http/route'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { hasPermission } from '@/lib/permissions/catalog'
import { indexExistingFiles, pauseIndexing } from '@/lib/search/manage-index'
import {
  type SearchIndexViewer,
  searchIndexStatus,
} from '@/lib/search/visual/indexer'

/**
 * Counts are for any settings reader. Which accounts are behind needs
 * `users.read`, and other accounts' file names `content.read`, as elsewhere.
 */
function viewer(user: Parameters<typeof hasPermission>[0]): SearchIndexViewer {
  return {
    accounts: hasPermission(user, 'users.read'),
    files: hasPermission(user, 'content.read'),
  }
}

const api = routes('/api/settings/search-index', {
  failure: { message: 'Internal server error' },
})

/** How far indexing for search has come, across every account's files. */
export const GET = api(async (request) => {
  const { user } = await requireSession(
    request,
    ADMIN_PERMISSIONS.readSearchIndex
  )
  return searchIndexStatus(viewer(user))
})

/** Queues every existing file that search hasn't read yet. */
export const POST = api(
  async (request) => {
    const { user } = await requireSession(
      request,
      ADMIN_PERMISSIONS.manageSearchIndex
    )
    const queued = await indexExistingFiles()
    return { queued, status: await searchIndexStatus(viewer(user)) }
  },
  { failure: { message: 'Could not queue files for indexing' } }
)

/** Takes every waiting file off the queue. */
export const DELETE = api(
  async (request) => {
    const { user } = await requireSession(
      request,
      ADMIN_PERMISSIONS.manageSearchIndex
    )
    const cleared = await pauseIndexing()
    return { cleared, status: await searchIndexStatus(viewer(user)) }
  },
  { failure: { message: 'Could not stop indexing' } }
)
