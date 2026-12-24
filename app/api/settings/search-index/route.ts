import { recordAudit } from '@/lib/audit'
import { requireSession } from '@/lib/http/access'
import { routes } from '@/lib/http/route'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { namesVisibleTo } from '@/lib/permissions/catalog'
import {
  clearQueue,
  queueExistingFiles,
  searchIndexStatus,
} from '@/lib/search/visual/indexer'

const audit = (action: string, files: number) =>
  recordAudit({
    category: 'settings',
    action,
    targetType: 'setting',
    targetName: 'Search indexing',
    details: { files },
  })

const api = routes('/api/settings/search-index')

/**
 * How far indexing for search has come, across every account's files. Counts
 * are for any settings reader, account and file names only for some.
 */
export const GET = api(async (request) => {
  const { user } = await requireSession(
    request,
    ADMIN_PERMISSIONS.readSearchIndex
  )
  return searchIndexStatus(namesVisibleTo(user))
})

/** Queues every existing file that search hasn't read yet. */
export const POST = api(
  async (request) => {
    const { user } = await requireSession(
      request,
      ADMIN_PERMISSIONS.manageSearchIndex
    )
    const queued = await queueExistingFiles()
    await audit('search_index.queued', queued)
    return { queued, status: await searchIndexStatus(namesVisibleTo(user)) }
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
    const cleared = await clearQueue()
    await audit('search_index.cleared', cleared)
    return { cleared, status: await searchIndexStatus(namesVisibleTo(user)) }
  },
  { failure: { message: 'Could not stop indexing' } }
)
