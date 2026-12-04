import { recordAudit } from '@/lib/audit'
import { requireSession } from '@/lib/http/access'
import { routes } from '@/lib/http/route'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import {
  clearQueue,
  queueExistingFiles,
  searchIndexStatus,
} from '@/lib/search/visual/indexer'

const api = routes('/api/settings/search-index', {
  failure: { message: 'Internal server error' },
})

/** How far indexing for search has come, across every account's files. */
export const GET = api(async (request) => {
  await requireSession(request, ADMIN_PERMISSIONS.readSearchIndex)
  return searchIndexStatus()
})

/** Queues every existing file that search hasn't read yet. */
export const POST = api(
  async (request) => {
    await requireSession(request, ADMIN_PERMISSIONS.manageSearchIndex)
    const queued = await queueExistingFiles()
    await recordAudit({
      category: 'settings',
      action: 'search_index.queued',
      targetType: 'setting',
      targetName: 'Search indexing',
      details: { files: queued },
    })
    return { queued, status: await searchIndexStatus() }
  },
  { failure: { message: 'Could not queue files for indexing' } }
)

/** Takes every waiting file off the queue. */
export const DELETE = api(
  async (request) => {
    await requireSession(request, ADMIN_PERMISSIONS.manageSearchIndex)
    const cleared = await clearQueue()
    await recordAudit({
      category: 'settings',
      action: 'search_index.cleared',
      targetType: 'setting',
      targetName: 'Search indexing',
      details: { files: cleared },
    })
    return { cleared, status: await searchIndexStatus() }
  },
  { failure: { message: 'Could not stop indexing' } }
)
