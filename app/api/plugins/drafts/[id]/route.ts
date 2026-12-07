import { requireSession } from '@/lib/http/access'
import { routes } from '@/lib/http/route'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { discardDraft } from '@/lib/plugins/drafts'

type Context = { params: Promise<{ id: string }> }

const api = routes('/api/plugins/drafts/[id]', {
  failure: { message: 'Failed to discard the draft' },
})

/** Discard draft: takes it off Waiting for review. Nothing was installed. */
export const DELETE = api(async (request, { params }: Context) => {
  await requireSession(request, ADMIN_PERMISSIONS.managePlugins)
  await discardDraft((await params).id)
  return { success: true }
})
