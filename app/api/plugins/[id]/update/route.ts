import { requireSession } from '@/lib/http/access'
import { readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { applyUpdate } from '@/lib/plugins/install'
import { SOURCE_BODY_LIMIT, updateInput } from '@/lib/plugins/requests'

type Context = { params: Promise<{ id: string }> }

const api = routes('/api/plugins/[id]/update', {
  failure: { message: 'Failed to update plugin' },
})

/**
 * Applies a new version the admin reviewed: from the editor, a draft, or
 * the plugin's own latest. 409 when the new source, the installed one or
 * its saved settings changed since the review.
 */
export const POST = api(async (request, { params }: Context) => {
  await requireSession(request, ADMIN_PERMISSIONS.managePlugins)
  return applyUpdate(
    (await params).id,
    await readJson(request, updateInput, { limit: SOURCE_BODY_LIMIT })
  )
})
