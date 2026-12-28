import { recordAudit } from '@/lib/audit'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { namesVisibleTo } from '@/lib/permissions/catalog'
import {
  clearQueue,
  queueExistingFiles,
  searchIndexStatus,
} from '@/lib/search/visual/indexer'
import { sessionRoutes } from '@/lib/utils/route-helpers'

const api = sessionRoutes('/api/settings/search-index')

const mutate = (
  key: 'queued' | 'cleared',
  run: () => Promise<number>,
  message: string
) =>
  api(
    async ({ user }) => {
      const files = await run()
      await recordAudit({
        category: 'settings',
        action: `search_index.${key}`,
        targetType: 'setting',
        targetName: 'Search indexing',
        details: { files },
      })
      return {
        [key]: files,
        status: await searchIndexStatus(namesVisibleTo(user)),
      }
    },
    { permission: ADMIN_PERMISSIONS.manageSearchIndex, failure: { message } }
  )

/**
 * How far indexing for search has come, across every account's files. Counts
 * are for any settings reader, account and file names only for some.
 */
export const GET = api(({ user }) => searchIndexStatus(namesVisibleTo(user)), {
  permission: ADMIN_PERMISSIONS.readSearchIndex,
})

/** Queues every existing file that search hasn't read yet. */
export const POST = mutate(
  'queued',
  queueExistingFiles,
  'Could not queue files for indexing'
)

/** Takes every waiting file off the queue. */
export const DELETE = mutate('cleared', clearQueue, 'Could not stop indexing')
