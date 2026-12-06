import { requireSession } from '@/lib/http/access'
import { routes } from '@/lib/http/route'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { pluginRuns } from '@/lib/plugins/service'

type Context = { params: Promise<{ id: string }> }

const api = routes('/api/plugins/[id]/runs', {
  failure: { message: 'Failed to load plugin activity' },
})

/**
 * Recent runs, newest first, 50 at a time: `?before=` the `next` id from the
 * last page for more, and `?failed=1` for failures only. What a plugin wrote
 * shows only on the runs it made for you.
 */
export const GET = api(async (request, { params }: Context) => {
  const { user } = await requireSession(
    request,
    ADMIN_PERMISSIONS.managePlugins
  )
  const query = new URL(request.url).searchParams
  const before = query.get('before')
  return pluginRuns((await params).id, user.id, {
    before: before && /^[a-z0-9-]{1,40}$/.test(before) ? before : undefined,
    failed: query.get('failed') === '1',
  })
})
